import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { describe, expect, it, onTestFinished } from "vitest";
import { TarWriter } from "../archive/tar.ts";
import { createDockerClient } from "./client.ts";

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
    consumers: [] as Array<{ Names: string[]; State: string }>,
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
});
