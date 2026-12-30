import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createDockerSimulator, VolumeTransferError } from "@everyos/system";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DockerBackups } from "./docker-backups.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

const create = { action: "create", name: "orphan_volume" } as const;
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "everyos-volumes-")));
  roots.push(root);
  const docker = createDockerSimulator();
  const dir = join(root, ".volume-backups-simulated");
  const backups = new DockerBackups(root, docker);
  return { root, dir, docker, backups, signal: new AbortController().signal };
}

describe("private Docker volume archives", () => {
  it("persists, verifies and recovers into a new volume without coupling deletion to Docker", async () => {
    const { root, dir, docker, backups, signal } = await fixture();
    const { id } = await backups.run(create, signal);
    const reopened = new DockerBackups(root, docker);
    const { archives } = await reopened.list();
    expect(archives).toEqual([
      expect.objectContaining({
        id,
        name: create.name,
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]);
    expect((await stat(join(dir, id, "volume.tar.gz"))).mode & 0o777).toBe(0o600);
    await reopened.run({ action: "verify", id }, signal);
    await expect(
      reopened.run({ action: "restore", id, name: create.name }, signal),
    ).rejects.toThrow("exists");
    await reopened.run({ action: "restore", id, name: "new_copy" }, signal);
    await reopened.run({ action: "delete", id }, signal);
    expect((await reopened.list()).archives).toHaveLength(0);
    const volumes = await docker.listVolumes();
    const source = volumes.find((v) => v.name === create.name);
    expect(source).toBeDefined();
    expect(volumes.find((v) => v.name === "new_copy")?.sizeBytes).toBe(source?.sizeBytes);
  });

  it("rejects altered bytes before Docker creates a destination and skips unreadable records", async () => {
    const { dir, backups, docker, signal } = await fixture();
    const { id } = await backups.run(create, signal);
    const file = join(dir, id, "volume.tar.gz");
    const bytes = await readFile(file);
    bytes[0] = 0;
    await writeFile(file, bytes);
    await expect(backups.run({ action: "verify", id }, signal)).rejects.toThrow("integrity");
    await expect(backups.run({ action: "restore", id, name: "bad_copy" }, signal)).rejects.toThrow(
      "integrity",
    );
    expect((await docker.listVolumes()).some((v) => v.name === "bad_copy")).toBe(false);
    await writeFile(join(dir, id, "manifest.json"), "{}");
    expect(await backups.list()).toMatchObject({ archives: [], unreadable: 1 });
  });

  it("refuses active sources, concurrent jobs and incomplete streams", async () => {
    const { dir, backups, docker, signal } = await fixture();
    await expect(backups.run({ ...create, name: "cloud_db" }, signal)).rejects.toThrow("in-use");
    docker.volumeTransfers.export = async (_, save) => {
      await save(
        Readable.from(
          (function* () {
            yield Buffer.from("partial");
            throw new Error("sensitive detail");
          })(),
        ),
      );
    };
    const first = backups.run(create, signal);
    await expect(backups.run(create, signal)).rejects.toThrow("already running");
    await expect(first).rejects.toThrow(/^failed$/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("removes captures an earlier agent left behind and nothing else", async () => {
    const { root, dir, docker, backups, signal } = await fixture();
    expect(await backups.cleanup()).toEqual({ resumed: 0, captures: 0, containers: 0 });
    const { id } = await backups.run(create, signal);
    const partial = join(dir, ".partial-" + "c".repeat(32));
    await mkdir(partial, { mode: 0o700 });
    await writeFile(join(partial, "volume.tar.gz"), "interrupted");
    // Outside data behind a link and names EveryOS never creates must survive.
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep"), "data");
    await symlink(outside, join(dir, ".partial-" + "d".repeat(32)));
    await mkdir(join(dir, ".partial-notes"));

    const restarted = new DockerBackups(root, docker);
    expect(await restarted.cleanup()).toEqual({ resumed: 0, captures: 2, containers: 0 });
    expect((await readdir(dir)).sort()).toEqual([".partial-notes", id].sort());
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("data");
    await restarted.run({ action: "verify", id }, signal);
  });

  it("never cleans up a running capture and unwinds it before shutdown completes", async () => {
    const { dir, backups, docker, signal } = await fixture();
    let started!: () => void;
    const capturing = new Promise<void>((resolve) => (started = resolve));
    let released = false;
    docker.volumeTransfers.export = async (_, save, jobSignal) => {
      try {
        await save(
          Readable.from(
            (async function* () {
              yield Buffer.from("partial");
              started();
              await new Promise((_, reject) =>
                jobSignal.addEventListener("abort", () => reject(new Error("aborted"))),
              );
            })(),
          ),
        );
      } finally {
        await new Promise((resolve) => setTimeout(resolve, 20));
        released = true;
      }
    };
    const job = backups.run(create, signal);
    const outcome = expect(job).rejects.toThrow(/^failed$/);
    await capturing;
    await expect(backups.cleanup()).rejects.toThrow("already running");
    expect(await readdir(dir)).toHaveLength(1);
    await backups.close();
    expect(released).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    await outcome;
    await expect(backups.run(create, signal)).rejects.toThrow(/^failed$/);
  });

  describe("of a volume in use", () => {
    const live = { action: "create" as const, name: "cloud_db", pause: ["nextcloud-db"] };
    async function running() {
      const f = await fixture();
      const state = async () =>
        (await f.docker.listContainers()).find((c) => c.name === "nextcloud-db")?.state;
      /** Runs `work` while the volume is being read. */
      const during = (work: () => Promise<void>) => {
        const original = f.docker.volumeTransfers.export.bind(f.docker.volumeTransfers);
        f.docker.volumeTransfers.export = (name, save, signal, pause) =>
          original(
            name,
            async (stream) => {
              await work();
              signal.throwIfAborted();
              await save(stream);
            },
            signal,
            pause,
          );
      };
      return { ...f, state, during, file: join(f.dir, "paused.json") };
    }

    it("records the agreed containers before pausing them and forgets them afterwards", async () => {
      const { dir, backups, signal, state, during, file } = await running();
      await expect(backups.run({ ...live, pause: ["other"] }, signal)).rejects.toThrow("in-use");
      let recorded: unknown;
      during(async () => {
        expect(await state()).toBe("paused");
        expect((await stat(file)).mode & 0o777).toBe(0o600);
        recorded = JSON.parse(await readFile(file, "utf8"));
      });
      const { id } = await backups.run(live, signal);
      expect(recorded).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
      expect(await state()).toBe("running");
      expect(await readdir(dir)).toEqual([id]);
      await backups.run({ action: "verify", id }, signal);
    });

    it("cancels a capture, continues the containers and keeps nothing", async () => {
      const { dir, backups, signal, state, during } = await running();
      expect(backups.cancel()).toBe(false);
      during(() => {
        expect(backups.cancel()).toBe(true);
        return Promise.resolve();
      });
      await expect(backups.run(live, signal)).rejects.toThrow(/^cancelled$/);
      expect(await state()).toBe("running");
      expect(await readdir(dir)).toEqual([]);
      expect(backups.cancel()).toBe(false);
    });

    it("resumes containers of a killed agent, also when Docker answers only later", async () => {
      const { root, dir, docker, file } = await running();
      const ids = ["e".repeat(64)];
      await mkdir(join(dir, ".partial-" + "c".repeat(32)), { recursive: true, mode: 0o700 });
      await writeFile(file, JSON.stringify(ids), { mode: 0o600 });
      const resume = vi.fn((_: readonly string[]) => Promise.resolve());
      resume.mockRejectedValueOnce(new Error("Docker is starting"));
      docker.volumeTransfers.resume = resume;
      const restarted = new DockerBackups(root, docker, { resumeRetryMs: 10 });
      await expect(restarted.cleanup()).rejects.toThrow("Docker is starting");
      expect(await readdir(dir)).toEqual(["paused.json"]);
      await vi.waitFor(async () => expect(await readdir(dir)).toEqual([]));
      expect(resume.mock.calls).toEqual([[ids], [ids]]);
      await restarted.close();
    });

    it("does not start another copy while earlier containers are still paused", async () => {
      const { backups, docker, signal, file } = await running();
      await backups.run(create, signal);
      await writeFile(file, JSON.stringify(["e".repeat(64)]), { mode: 0o600 });
      docker.volumeTransfers.resume = () => Promise.reject(new VolumeTransferError("paused"));
      await expect(backups.run(live, signal)).rejects.toThrow(/^paused$/);
      expect(await readFile(file, "utf8")).toContain("e".repeat(64));
      await backups.close();
    });

    it("drops an incomplete record because nothing was paused yet", async () => {
      const { backups, docker, dir, signal, file } = await running();
      const { id } = await backups.run(create, signal);
      await writeFile(file, '["' + "e".repeat(20), { mode: 0o600 });
      const resume = vi.spyOn(docker.volumeTransfers, "resume");
      expect(await backups.cleanup()).toMatchObject({ resumed: 0 });
      expect(resume).not.toHaveBeenCalled();
      expect(await readdir(dir)).toEqual([id]);
    });
  });

  it("never follows a symlink as a backup directory or archive", async () => {
    const { root, dir, backups, signal } = await fixture();
    const { id } = await backups.run(create, signal);
    const file = join(dir, id, "volume.tar.gz");
    await rm(file);
    await symlink(join(dir, id, "manifest.json"), file);
    await expect(backups.run({ action: "verify", id }, signal)).rejects.toThrow("integrity");
    const alias = "b".repeat(32);
    await symlink(root, join(dir, alias));
    await expect(backups.run({ action: "delete", id: alias }, signal)).rejects.toThrow("Unsafe");
    expect(await readdir(dir)).toContain(id);
  });
});
