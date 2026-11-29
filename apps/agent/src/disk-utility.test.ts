import type * as FsPromises from "node:fs/promises";
import type * as Inventory from "./disk-utility-inventory.ts";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@everyos/agent-protocol";
import { silentLogger } from "@everyos/logger";
import type { DiskManager, AptManager } from "@everyos/system";
import { DiskUtility } from "./disk-utility.ts";
import { parseUtilityDevices, type InternalDevice } from "./disk-utility-inventory.ts";

const mock = vi.hoisted(() => ({
  inventory: vi.fn(),
  tool: vi.fn(),
  pin: vi.fn(),
  benchmark: vi.fn(),
  install: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof FsPromises>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const info = await actual.lstat(...args);
      Object.defineProperty(info, "uid", { value: 0 });
      return info;
    },
  };
});
vi.mock("./disk-utility-inventory.ts", async (original) => ({
  ...(await original<typeof Inventory>()),
  collectUtilityDevices: mock.inventory,
  utilityTools: () =>
    Promise.resolve(
      new Map(
        [
          "lsblk",
          "dmsetup",
          "apt-get",
          "apt-cache",
          "dpkg-query",
          "e2fsck",
          "wipefs",
          "mkfs.ext4",
        ].map((name) => [name, `/unused/${name}`]),
      ),
    ),
  verifyUtilityIdentity: () => Promise.resolve(),
}));
vi.mock("./disk-utility-runner.ts", () => ({
  runUtilityTool: mock.tool,
  pinUtilityDevice: mock.pin,
  benchmarkUtilityDevice: mock.benchmark,
  copyUtilityBytes: vi.fn(),
}));
vi.mock("./disk-utility-alias.ts", () => ({
  cleanupUtilityAlias: vi.fn(),
  withUtilityAlias: async (
    _node: unknown,
    _tools: unknown,
    _options: unknown,
    run: (handle: unknown) => Promise<unknown>,
  ) => run({ fd: 99, sync: () => Promise.resolve() }),
}));
const actor: Actor = {
  kind: "user",
  userId: "owner",
  username: "admin",
  role: "admin",
  sessionId: "session",
};
const other: Actor = { ...actor, userId: "other" };
const roots: string[] = [];
let nodes: InternalDevice[];
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const uid = process.getuid;
beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  process.getuid = () => 0;
  nodes = parseUtilityDevices(
    {
      blockdevices: [
        {
          name: "sda",
          type: "disk",
          size: 1024 ** 3,
          "maj:min": "8:0",
          pttype: "gpt",
          children: [
            {
              name: "sda1",
              type: "part",
              start: 2048,
              size: 256 * 1024 ** 2,
              fstype: "ext4",
              "maj:min": "8:1",
            },
          ],
        },
      ],
    },
    "",
  );
  for (const node of nodes) {
    node.diskseq = "1";
    node.actions = ["benchmark", "check", "format", "clone", "partition-create", "label"];
    node.formats = ["ext4"];
  }
  mock.inventory.mockImplementation(() => Promise.resolve(structuredClone(nodes)));
  mock.tool.mockResolvedValue({ code: 0, output: "" });
  mock.pin.mockResolvedValue({
    fd: 99,
    close: () => Promise.resolve(),
    sync: () => Promise.resolve(),
  });
  mock.install.mockResolvedValue({ ok: true });
});
afterEach(async () => {
  Object.defineProperty(process, "platform", platform);
  if (uid) process.getuid = uid;
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "everyos-utility-unit-"));
  roots.push(root);
  const options = {
    stateDir: root,
    mode: "production" as const,
    disks: { source: "host" } as DiskManager,
    apt: { installDiskUtility: mock.install } as unknown as AptManager,
    logger: silentLogger,
    dockerPaths: () => Promise.resolve({ paths: [], known: true }),
  };
  const engine = new DiskUtility(options);
  await engine.inspect(actor);
  return { engine, root, options };
}
async function terminal(engine: DiskUtility, id: string) {
  await vi.waitFor(() => expect(engine.job(id, actor).state).not.toBe("running"));
  return engine.job(id, actor);
}
async function plan(engine: DiskUtility) {
  return engine.plan({ action: "benchmark", targetId: nodes[0]!.id }, actor);
}

describe("disk utility plans and execution guards", () => {
  it("binds immutable plans to both the person and session, with expiry", async () => {
    const { engine } = await fixture();
    const original = await plan(engine);
    original.confirmation = "tampered";
    original.request.action = "format";
    expect(engine.preview(original.id, actor).request.action).toBe("benchmark");
    expect(() => engine.preview(original.id, other)).toThrow("DISK_PLAN_EXPIRED");
    expect(() => engine.preview(original.id, { ...actor, sessionId: "new-session" })).toThrow(
      "DISK_PLAN_EXPIRED",
    );
    vi.spyOn(Date, "now").mockReturnValue(original.expiresAt + 1);
    expect(() => engine.preview(original.id, actor)).toThrow("DISK_PLAN_EXPIRED");
  });
  it("requires exact target verification before calling any device runner", async () => {
    const { engine } = await fixture();
    const prepared = await plan(engine);
    await expect(
      engine.start({ id: prepared.id, confirmation: "sda", acknowledged: true }, actor, null),
    ).rejects.toThrow("DISK_CONFIRMATION_REQUIRED");
    expect(mock.pin).not.toHaveBeenCalled();
  });
  it.each(["identity", "mountpoints", "readOnly", "protected", "busy"])(
    "rejects a changed %s after review before opening a device",
    async (field) => {
      const { engine } = await fixture();
      const prepared = await plan(engine);
      if (field === "identity") nodes[0]!.identity = "replacement";
      if (field === "mountpoints") nodes[0]!.mountpoints = ["/media/external"];
      if (field === "readOnly") nodes[0]!.readOnly = true;
      if (field === "protected") nodes[0]!.protection = ["docker-storage"];
      if (field === "busy") nodes[0]!.busy = true;
      await expect(
        engine.start(
          { id: prepared.id, confirmation: prepared.confirmation, acknowledged: true },
          actor,
          null,
        ),
      ).rejects.toThrow("DISK_PLAN_STALE");
      expect(mock.pin).not.toHaveBeenCalled();
    },
  );
  it("rejects unsupported filesystems, unsafe labels, overlapping partitions and same-disk clones", async () => {
    const { engine } = await fixture();
    const targetId = nodes[0]!.id;
    await expect(
      engine.plan({ action: "format", targetId, filesystem: "xfs" }, actor),
    ).rejects.toThrow("DISK_FILESYSTEM_UNSUPPORTED");
    await expect(
      engine.plan({ action: "label", targetId, label: "-danger" }, actor),
    ).rejects.toThrow("DISK_LABEL_INVALID");
    await expect(
      engine.plan(
        { action: "partition-create", targetId, startBytes: 1024 ** 2, sizeBytes: 512 * 1024 ** 2 },
        actor,
      ),
    ).rejects.toThrow("DISK_PARTITION_LAYOUT_INVALID");
    await expect(
      engine.plan({ action: "clone", targetId, sourceId: nodes[1]!.id }, actor),
    ).rejects.toThrow("DISK_CLONE_TARGET_INVALID");
    expect(mock.pin).not.toHaveBeenCalled();
  });
  it("uses a plan once, shares its writer lock with Storage, and permits only its owner to cancel", async () => {
    const { engine } = await fixture();
    mock.benchmark.mockImplementation(
      (_handle, _size, _job, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () =>
              reject(signal.reason instanceof Error ? signal.reason : new Error("DISK_CANCELLED")),
            { once: true },
          ),
        ),
    );
    const prepared = await plan(engine);
    const next = await plan(engine);
    const job = await engine.start(
      { id: prepared.id, confirmation: prepared.confirmation, acknowledged: true },
      actor,
      null,
    );
    expect(() => engine.preview(prepared.id, actor)).toThrow("DISK_PLAN_EXPIRED");
    await expect(
      engine.start(
        { id: next.id, confirmation: next.confirmation, acknowledged: true },
        actor,
        null,
      ),
    ).rejects.toThrow("DISK_BUSY");
    await expect(engine.exclusive(() => Promise.resolve())).rejects.toThrow("DISK_BUSY");
    expect(() => engine.cancel(job.id, other)).toThrow("DISK_JOB_NOT_FOUND");
    await vi.waitFor(() => expect(mock.benchmark).toHaveBeenCalled());
    engine.cancel(job.id, actor);
    expect(await terminal(engine, job.id)).toMatchObject({
      state: "cancelled",
      partial: false,
      cancellable: false,
    });
    await expect(engine.exclusive(() => Promise.resolve("released"))).resolves.toBe("released");
  });
  it("persists partial changes before a destructive tool fails and exposes its real diagnostics", async () => {
    const { engine, root } = await fixture();
    mock.tool.mockImplementation(async (_tools, tool) => {
      if (tool === "mkfs.ext4") {
        const records = engine.inspect(actor);
        await records;
        throw Object.assign(new Error("DISK_TOOL_FAILED"), {
          output: "fixture tool: device I/O failure",
        });
      }
      return { code: 0, output: "" };
    });
    const prepared = await engine.plan(
      { action: "format", targetId: nodes[0]!.id, filesystem: "ext4", label: "DATA" },
      actor,
    );
    const job = await engine.start(
      { id: prepared.id, confirmation: prepared.confirmation, acknowledged: true },
      actor,
      null,
    );
    const finished = await terminal(engine, job.id);
    expect(finished).toMatchObject({
      state: "failed",
      partial: true,
      error: "DISK_TOOL_FAILED",
      output: ["fixture tool: device I/O failure"],
    });
    const stored = JSON.parse(await readFile(join(root, "jobs", `${job.id}.json`), "utf8"));
    expect(stored.job.partial).toBe(true);
    expect(() => engine.job(job.id, other)).toThrow("DISK_JOB_NOT_FOUND");
  });
  it("restores partition image plans without requiring whole-disk GPT relocation tools", async () => {
    const { engine, root } = await fixture();
    const id = randomUUID();
    await writeFile(join(root, "images", `${id}.img`), "data");
    await writeFile(
      join(root, "images", `${id}.json`),
      JSON.stringify({
        id,
        name: "Fixture partition image",
        sizeBytes: 4,
        sha256: "a".repeat(64),
        kind: "part",
        table: "gpt",
        createdAt: 1,
      }),
    );
    nodes[1]!.actions.push("image-restore");
    await expect(
      engine.plan({ action: "image-restore", targetId: nodes[1]!.id, imageId: id }, actor),
    ).resolves.toMatchObject({ action: "image-restore" });
    expect(mock.pin).not.toHaveBeenCalled();
  });

  it("marks persisted running jobs interrupted after restart without rerunning them", async () => {
    const { engine, root, options } = await fixture();
    const id = randomUUID();
    await writeFile(
      join(root, "jobs", `${id}.json`),
      JSON.stringify({
        userId: "owner",
        job: {
          id,
          action: "format",
          target: "/dev/sda",
          targetId: nodes[0]!.id,
          state: "running",
          stage: "mkfs.ext4",
          bytesDone: 0,
          bytesTotal: null,
          percent: null,
          startedAt: Date.now(),
          finishedAt: null,
          cancellable: false,
          partial: true,
          error: null,
          output: [],
          result: {},
        },
      }),
    );
    const restarted = new DiskUtility(options);
    await restarted.inspect(actor);
    expect(restarted.job(id, actor)).toMatchObject({
      state: "interrupted",
      partial: true,
      error: "DISK_OPERATION_INTERRUPTED",
    });
    expect(mock.pin).not.toHaveBeenCalled();
    expect(engine).not.toBe(restarted);
  });
  it("keeps hardware erase quarantine across repeated restarts and unknown controller output", async () => {
    const { root, options } = await fixture();
    const id = randomUUID();
    await writeFile(
      join(root, "jobs", `${id}.json`),
      JSON.stringify({
        userId: "owner",
        job: {
          id,
          action: "erase",
          target: "/dev/sda",
          targetId: nodes[0]!.id,
          state: "interrupted",
          stage: "nvme-sanitize",
          bytesDone: 0,
          bytesTotal: null,
          percent: null,
          startedAt: Date.now(),
          finishedAt: Date.now(),
          cancellable: false,
          partial: true,
          error: "DISK_OPERATION_INTERRUPTED",
          output: [],
          result: { hardwarePending: true },
        },
      }),
    );
    const restarted = new DiskUtility(options);
    expect((await restarted.inspect(actor)).reason).toBe("sanitize-recovery-required");
    await expect(restarted.exclusive(() => Promise.resolve())).rejects.toThrow("DISK_BUSY");
  });
  it("guards legacy Storage unmounts from newly-used Docker storage", async () => {
    const { engine } = await fixture();
    nodes[1]!.uuid = "fixture";
    nodes[1]!.managed = true;
    nodes[1]!.protected = true;
    const run = vi.fn();
    await expect(engine.mountControl("fixture", "unmount", run)).rejects.toThrow(
      "System or Docker storage is protected",
    );
    expect(run).not.toHaveBeenCalled();
  });
  it("does not enable privileged host operations in development mode", async () => {
    const { options } = await fixture();
    const engine = new DiskUtility({ ...options, mode: "development" });
    await expect(plan(engine)).rejects.toThrow("DISK_HOST_UNAVAILABLE");
    expect((await engine.inspect(actor)).source).toBe("host");
  });
});
