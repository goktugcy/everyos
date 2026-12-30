import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { TarWriter } from "../archive/tar.ts";
import { createDockerClient } from "./client.ts";

// Only the pauses between attempts to resume a container use this.
vi.mock("node:timers/promises", () => ({ setTimeout: () => Promise.resolve() }));

const imageId = "sha256:" + "b".repeat(64);
const helperId = "a".repeat(64);
const helperPath = "/containers/" + helperId;
const target = "/net.everyos.volume-recovery";
const signal = new AbortController().signal;

interface Helper {
  HostConfig: { Mounts: [{ Source: string; Target: string; ReadOnly: boolean }] };
}

async function engine() {
  const dir = await mkdtemp(join(tmpdir(), "eos-vol-"));
  const socket = join(dir, "d.sock");
  const chunks: Buffer[] = [];
  const writer = new TarWriter((chunk) => {
    chunks.push(chunk);
    return Promise.resolve();
  });
  await writer.file(
    { name: target.slice(1) + "/file", size: 5, mode: 0o640, mtime: 0 },
    Buffer.from("hello"),
  );
  await writer.end();
  const tar = Buffer.concat(chunks);
  const requests: string[] = [];
  const helpers: Helper[] = [];
  const uploads: Buffer[] = [];
  const state = {
    consumers: [] as Array<{ Id?: string; Names: string[]; State: string }>,
    unpauseFailures: 0,
    options: null as Record<string, string> | null,
    hasImage: true,
    truncated: false,
    race: false,
    failUpload: false,
    leftovers: {} as Record<string, unknown>,
  };
  let created: Record<string, unknown> | undefined;
  let current: Helper | undefined;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://docker");
    const path = url.pathname.replace(/^\/v1\.47/, "");
    const key = req.method + " " + path;
    requests.push(key);
    const reply = (value: unknown, status = 200) => {
      res.writeHead(status, { "API-Version": "1.47", "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const volume = {
      Driver: "local",
      Scope: "local",
      Options: state.options,
      CreatedAt: "2026-01-01",
    };
    if (path === "/_ping") return reply("OK");
    if (key === "GET /volumes/source") return reply({ ...volume, Name: "source" });
    if (key === "GET /volumes/copy") return created ? reply(created) : reply({}, 404);
    if (key === "GET /containers/json") {
      if (url.searchParams.get("all") !== "1" || !url.searchParams.has("filters"))
        return reply({}, 400);
      if (url.searchParams.get("filters")?.includes("label"))
        return reply(Object.keys(state.leftovers).map((Id) => ({ Id })));
      return reply([
        ...state.consumers,
        ...(current ? [{ Id: helperId, Names: ["/helper"], State: "created" }] : []),
      ]);
    }
    const [, consumerId, verb] = /^\/containers\/([a-f0-9]{64})\/(\w+)$/.exec(path) ?? [];
    if (consumerId && consumerId !== helperId && !(consumerId in state.leftovers)) {
      const consumer = state.consumers.find((c) => c.Id === consumerId);
      if (!consumer) return reply({}, 404);
      if (key.startsWith("GET ") && verb === "json")
        return reply({ State: { Paused: consumer.State === "paused" } });
      if (verb === "unpause" && state.unpauseFailures-- > 0) return reply({}, 500);
      if (consumer.State !== (verb === "pause" ? "running" : "paused")) return reply({}, 409);
      consumer.State = verb === "pause" ? "paused" : "running";
      res.writeHead(204, { "API-Version": "1.47" });
      return res.end();
    }
    const leftover = Object.keys(state.leftovers).find((id) =>
      path.startsWith("/containers/" + id),
    );
    if (leftover) {
      if (req.method === "DELETE") return reply({});
      return reply(state.leftovers[leftover]);
    }
    if (key === "GET /images/json") return reply([{ Id: imageId }]);
    if (key === "GET /images/" + imageId + "/json")
      return reply({ Config: { Volumes: state.hasImage ? null : { "/data": {} } } });
    if (key === "DELETE " + helperPath) {
      current = undefined;
      return reply({});
    }
    if (key === "GET " + helperPath + "/json" && current) {
      const mount = current.HostConfig.Mounts[0];
      return reply({
        Mounts: [
          { Type: "volume", Name: mount.Source, Destination: mount.Target, RW: !mount.ReadOnly },
        ],
      });
    }
    if (
      key === "GET " + helperPath + "/archive" &&
      current &&
      url.searchParams.get("path") === current.HostConfig.Mounts[0].Target
    ) {
      res.writeHead(200, { "Content-Type": "application/x-tar" });
      res.end(state.truncated ? tar.subarray(0, tar.length - 512) : tar);
      return;
    }
    void buffer(req).then((bytes) => {
      if (key === "POST /volumes/create") {
        created = { ...volume, ...(JSON.parse(bytes.toString()) as Record<string, unknown>) };
        if (state.race) created.Labels = null;
        return reply(created, 201);
      }
      if (key === "POST /containers/create") {
        current = JSON.parse(bytes.toString()) as Helper;
        helpers.push(current);
        return reply({ Id: helperId }, 201);
      }
      if (
        key === "PUT " + helperPath + "/archive" &&
        current &&
        url.searchParams.get("path") === "/" &&
        req.headers["content-type"] === "application/x-tar"
      ) {
        uploads.push(bytes);
        return reply({}, state.failUpload ? 500 : 200);
      }
      reply({}, 400);
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  onTestFinished(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  const client = createDockerClient({
    socketPaths: [socket],
    isProtected: (name) => name === "protected",
  });
  return { transfers: client.volumeTransfers, state, requests, helpers, uploads, tar };
}

describe("volume transfers over a Docker Unix socket", () => {
  it("rejects a truncated tar even when the Engine reports HTTP success", async () => {
    const { transfers, state, requests } = await engine();
    state.truncated = true;
    await expect(
      transfers.export(
        "source",
        async (stream) => {
          await buffer(stream);
        },
        signal,
      ),
    ).rejects.toThrow("integrity");
    expect(requests.at(-1)).toBe("DELETE " + helperPath);
  });

  it("streams a tar between isolated, never-started mounts and removes only the helpers", async () => {
    const { transfers, requests, helpers, uploads, tar } = await engine();
    const saved: Buffer[] = [];
    await transfers.export(
      "source",
      async (stream) => {
        saved.push(await buffer(stream));
      },
      signal,
    );
    expect(saved).toEqual([tar]);
    await transfers.restore("copy", () => Readable.from(saved), signal);
    expect(uploads).toEqual([tar]);
    for (const [index, name] of ["source", "copy"].entries()) {
      expect(helpers[index]).toMatchObject({
        Image: imageId,
        NetworkDisabled: true,
        HostConfig: {
          ReadonlyRootfs: index === 0,
          NetworkMode: "none",
          CapDrop: ["ALL"],
          Mounts: [
            {
              Type: "volume",
              Source: name,
              Target: target,
              ReadOnly: index === 0,
              VolumeOptions: { NoCopy: true },
            },
          ],
        },
      });
    }
    expect(requests.filter((key) => !key.startsWith("GET "))).toEqual([
      "POST /containers/create",
      "DELETE " + helperPath,
      "POST /volumes/create",
      "POST /containers/create",
      "PUT " + helperPath + "/archive",
      "DELETE " + helperPath,
    ]);
  });

  it("rejects unsafe or in-use mounts, images with implicit volumes and name collisions", async () => {
    const { transfers, requests, state, tar } = await engine();
    const save = () => transfers.export("source", () => Promise.resolve(), signal);
    state.consumers = [{ Names: ["/db"], State: "running" }];
    await expect(save()).rejects.toThrow("in-use");
    state.consumers = [{ Names: ["/protected"], State: "exited" }];
    await expect(save()).rejects.toThrow("unsupported");
    state.consumers = [];
    state.options = { type: "none", o: "bind", device: "/data" };
    await expect(save()).rejects.toThrow("unsupported");
    state.options = null;
    state.hasImage = false;
    await expect(save()).rejects.toThrow("no-image");
    state.hasImage = true;
    await expect(transfers.restore("source", () => Readable.from([tar]), signal)).rejects.toThrow(
      "exists",
    );
    state.race = true;
    await expect(transfers.restore("copy", () => Readable.from([tar]), signal)).rejects.toThrow(
      "exists",
    );
    expect(requests.filter((key) => !key.startsWith("GET "))).toEqual(["POST /volumes/create"]);
  });

  it("removes only containers that match an abandoned helper exactly", async () => {
    const { transfers, state, requests } = await engine();
    const helper = (change: object = {}) => ({
      State: { Status: "created" },
      Config: {
        Labels: { "net.everyos.volume-recovery": "key" },
        Entrypoint: ["/everyos-no-executable-key"],
      },
      Mounts: [{ Type: "volume", Name: "source", Destination: target }],
      ...change,
    });
    const abandoned = "1".repeat(64);
    state.leftovers = {
      [abandoned]: helper(),
      ["2".repeat(64)]: helper({ State: { Status: "running" } }),
      ["3".repeat(64)]: helper({
        Config: { Labels: { "net.everyos.volume-recovery": "key" }, Entrypoint: ["/bin/sh"] },
      }),
      ["4".repeat(64)]: helper({ Mounts: [{ Type: "bind", Destination: target }] }),
      ["5".repeat(64)]: helper({ Mounts: [] }),
    };
    expect(await transfers.cleanup()).toBe(1);
    expect(requests.filter((key) => !key.startsWith("GET "))).toEqual([
      "DELETE /containers/" + abandoned,
    ]);
  });

  it("cleans up after a racing consumer or a failed upload without deleting any volumes", async () => {
    const { transfers, state, requests, tar } = await engine();
    await expect(
      transfers.export(
        "source",
        async (stream) => {
          await buffer(stream);
          state.consumers = [{ Names: ["/db"], State: "running" }];
        },
        signal,
      ),
    ).rejects.toThrow("in-use");
    state.consumers = [];
    state.failUpload = true;
    await expect(transfers.restore("copy", () => Readable.from([tar]), signal)).rejects.toThrow();
    expect(requests.filter((key) => key.startsWith("DELETE "))).toEqual([
      "DELETE " + helperPath,
      "DELETE " + helperPath,
    ]);
  });

  describe("while containers are running", () => {
    const [db, web, held, stopped] = ["1", "2", "3", "4"].map((digit) => digit.repeat(64));
    async function live() {
      const fake = await engine();
      fake.state.consumers = [
        { Id: db!, Names: ["/db"], State: "running" },
        { Id: web!, Names: ["/web"], State: "running" },
        { Id: held!, Names: ["/held"], State: "paused" },
        { Id: stopped!, Names: ["/stopped"], State: "exited" },
      ];
      const states = () => fake.state.consumers.map((c) => c.State);
      const pause = {
        containers: ["db", "web"],
        begin: vi.fn((ids: readonly string[]) => {
          fake.requests.push("begin " + ids.map((id) => id[0]).join());
          return Promise.resolve();
        }),
        end: vi.fn(() => {
          fake.requests.push("end");
          return Promise.resolve();
        }),
      };
      const save = async (stream: Readable) => {
        await buffer(stream);
      };
      const changes = () => fake.requests.filter((key) => !key.startsWith("GET "));
      return { ...fake, states, pause, save, changes };
    }
    const before = ["running", "running", "paused", "exited"];

    it("pauses exactly the agreed containers for the copy and lets them continue", async () => {
      const { transfers, requests, states, pause } = await live();
      let during: string[] = [];
      await transfers.export(
        "source",
        async (stream) => {
          during = states();
          await buffer(stream);
        },
        signal,
        pause,
      );
      expect(during).toEqual(["paused", "paused", "paused", "exited"]);
      expect(states()).toEqual(before);
      expect(requests.filter((key) => !key.startsWith("GET ") || key.endsWith("/archive"))).toEqual(
        [
          "POST /containers/create",
          "begin 1,2",
          `POST /containers/${db}/pause`,
          `POST /containers/${web}/pause`,
          `GET ${helperPath}/archive`,
          `POST /containers/${db}/unpause`,
          `POST /containers/${web}/unpause`,
          "end",
          "DELETE " + helperPath,
        ],
      );
    });

    it("changes nothing when a container was not agreed to or cannot be paused", async () => {
      const { transfers, state, states, pause, save, changes } = await live();
      await expect(
        transfers.export("source", save, signal, { ...pause, containers: ["db"] }),
      ).rejects.toThrow("in-use");
      await expect(transfers.export("source", save, signal)).rejects.toThrow("in-use");
      state.consumers[1]!.State = "restarting";
      await expect(transfers.export("source", save, signal, pause)).rejects.toThrow("in-use");
      state.consumers[1]!.State = "running";
      expect(changes()).toEqual([]);
      // Without a durable record nobody would resume the containers after a crash.
      pause.begin.mockRejectedValueOnce(new Error("disk full"));
      await expect(transfers.export("source", save, signal, pause)).rejects.toThrow("disk full");
      expect(changes()).toEqual(["POST /containers/create", "DELETE " + helperPath]);
      expect(pause.end).not.toHaveBeenCalled();
      expect(states()).toEqual(before);
    });

    it("rejects a copy during which a container started or continued", async () => {
      const { transfers, state, states, pause } = await live();
      const changing = (change: () => void) =>
        transfers.export(
          "source",
          async (stream) => {
            await buffer(stream);
            change();
          },
          signal,
          pause,
        );
      await expect(changing(() => (state.consumers[0]!.State = "running"))).rejects.toThrow(
        "in-use",
      );
      expect(states()).toEqual(before);
      await expect(changing(() => (state.consumers[3]!.State = "running"))).rejects.toThrow(
        "in-use",
      );
      expect(states()).toEqual(["running", "running", "paused", "running"]);
      expect(pause.end).toHaveBeenCalledTimes(2);
    });

    it("lets containers continue after a failed or cancelled copy", async () => {
      const { transfers, state, states, pause, save } = await live();
      state.truncated = true;
      await expect(transfers.export("source", save, signal, pause)).rejects.toThrow("integrity");
      expect(states()).toEqual(before);
      state.truncated = false;
      const controller = new AbortController();
      await expect(
        transfers.export(
          "source",
          () => {
            controller.abort();
            return Promise.reject(new Error("aborted"));
          },
          controller.signal,
          pause,
        ),
      ).rejects.toThrow("aborted");
      expect(states()).toEqual(before);
      expect(pause.end).toHaveBeenCalledTimes(2);
    });

    it("retries resuming, ignores removed containers and keeps the record if one stays paused", async () => {
      const { transfers, state, states, pause, save, requests } = await live();
      state.unpauseFailures = 2;
      await transfers.export("source", save, signal, pause);
      expect(states()).toEqual(before);
      expect(pause.end).toHaveBeenCalledTimes(1);

      state.unpauseFailures = Infinity;
      await expect(transfers.export("source", save, signal, pause)).rejects.toThrow("paused");
      expect(pause.end).toHaveBeenCalledTimes(1);
      expect(requests.at(-1)).toBe("DELETE " + helperPath);

      state.unpauseFailures = 0;
      state.consumers.splice(1, 1);
      await transfers.resume([db!, web!]);
      expect(states()).toEqual(["running", "paused", "exited"]);
    });
  });
});
