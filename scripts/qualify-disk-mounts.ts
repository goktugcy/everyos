/** Real integration in a disposable Linux VM; allocates its own loops and accepts no device path. */
import assert from "node:assert/strict";
import {
  mkdtemp,
  chmod,
  chown,
  mkdir,
  open,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { DiskUtility } from "../apps/agent/src/disk-utility.ts";
import { utilityMounts, unmountUtilityVolume } from "../apps/agent/src/disk-utility-mounts.ts";
import { utilityTools } from "../apps/agent/src/disk-utility-inventory.ts";
import { randomUUID } from "node:crypto";
import {
  createDiskManager,
  createAptManager,
  runCommand,
  findExecutable,
} from "../packages/system/src/index.ts";
import { silentLogger } from "../packages/logger/src/index.ts";
import type { Actor } from "../packages/agent-protocol/src/index.ts";
import type { DiskUtilityRequest } from "../packages/shared/src/disk-utility.ts";

assert(process.platform === "linux" && process.getuid?.() === 0);
assert(process.argv.includes("--disposable-vm"), "Disposable VM acknowledgement required");
const root = await mkdtemp("/tmp/everyos-disk-utility-mounts-");
const mountRoot = await mkdtemp("/tmp/everyos-disk-managed-");
await chmod(root, 0o700);
await chmod(mountRoot, 0o755);
await writeFile(join(root, ".disposable-disk-fixture"), "EveryOS disposable disk images\n");
const run = async (name: string, args: string[]) => {
  const binary = await findExecutable(name);
  assert(binary, `Missing native fixture dependency ${name}`);
  return (await runCommand(binary, args, { timeoutMs: 30_000 })).trim();
};
const image = join(root, "owned.img");
const backing = await open(image, "wx", 0o600);
await backing.truncate(128 * 1024 ** 2);
await backing.close();
const loop = await run("losetup", ["--find", "--show", image]);
assert(/^\/dev\/loop\d+$/.test(loop));
const point = join(root, "external");
await mkdir(point);
const disks = createDiskManager({ mountRoot, fixture: { root, devices: [loop] } });
const utility = new DiskUtility({
  mode: "production",
  stateDir: join(root, "agent"),
  fixture: { root, devices: [loop] },
  disks,
  apt: createAptManager(),
  logger: silentLogger,
  dockerPaths: () => Promise.resolve({ paths: [], known: true }),
});
const actor: Actor = {
  kind: "user",
  userId: "fixture",
  username: "fixture",
  role: "admin",
  sessionId: "fixture",
};
const cases: string[] = [];
const fresh = async () => {
  await run("udevadm", ["trigger", "--action=change", `/sys/class/block/${basename(loop)}`]);
  await run("udevadm", ["settle", "--timeout=10"]);
  const node = (await utility.inspect(actor)).devices.find((n) => n.path === loop);
  assert(node, "Owned loop is visible");
  return node;
};
const execute = async (input: Omit<DiskUtilityRequest, "targetId">) => {
  const node = await fresh();
  const plan = await utility.plan({ ...input, targetId: node.id }, actor);
  const job = await utility.start(
    { id: plan.id, confirmation: plan.confirmation, acknowledged: true },
    actor,
    { uid: 1000, gid: 1000 },
  );
  for (let attempt = 0; attempt < 300; attempt++) {
    const next = utility.job(job.id, actor);
    if (next.state !== "running" && next.finishedAt !== null) return { job: next, plan };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Owned fixture job timed out");
};
let opened: Awaited<ReturnType<typeof open>> | null = null;
try {
  await run("mkfs.ext4", ["-F", loop]);
  await run("mount", ["--", loop, point]);
  await writeFile(join(point, "keep.txt"), "Do not destroy an open fixture file.\n");
  opened = await open(join(point, "keep.txt"));
  const before = await run("blkid", ["-s", "UUID", "-o", "value", loop]);
  const busy = await execute({ action: "format", filesystem: "ext4", label: "FORBIDDEN" });
  assert.equal(busy.job.error, "DISK_UNMOUNT_BUSY", JSON.stringify(busy.job));
  assert.equal(busy.job.partial, false);
  assert.equal(
    await readFile(join(point, "keep.txt"), "utf8"),
    "Do not destroy an open fixture file.\n",
  );
  assert.equal(await run("blkid", ["-s", "UUID", "-o", "value", loop]), before);
  cases.push("busy-external-volume-stops-before-format-and-preserves-files-and-uuid");
  await opened.close();
  opened = null;
  await run("mount", ["-o", "remount,ro", point]);
  assert.equal((await fresh()).readOnly, true);
  const formatted = await execute({ action: "format", filesystem: "exfat", label: "FORMATTED" });
  assert.equal(formatted.job.state, "succeeded", JSON.stringify(formatted.job));
  assert(formatted.plan.warnings.includes("unmount-family"));
  assert.equal((await fresh()).mountpoints.length, 0);
  assert.equal(await run("blkid", ["-s", "TYPE", "-o", "value", loop]), "exfat");
  cases.push("soft-read-only-external-volume-is-unmounted-before-real-exfat-format");
  // Existing Unix ownership belongs to the fixture account before the read-only mount.
  await run("mkfs.ext4", ["-F", loop]);
  await run("mount", ["--", loop, point]);
  await chown(point, 1000, 1000);
  await run("umount", ["--", point]);
  await run("mount", ["-t", "ext4", "-o", "ro", "--", loop, point]);
  const mount = utilityMounts(await readFile("/proc/1/mountinfo", "utf8")).find(
    (m) => m.path === point,
  )!;
  const tools = await utilityTools();
  await assert.rejects(
    unmountUtilityVolume({ ...mount, line: mount.line + " changed" }, tools, {
      jobId: randomUUID(),
      signal: AbortSignal.timeout(40_000),
      fixture: false,
    }),
    /DISK_MOUNT_CHANGED/,
  );
  assert((await fresh()).mountpoints.includes(point));
  cases.push("changed-mount-record-is-rejected-without-unmounting-the-volume");
  await unmountUtilityVolume(mount, tools, {
    jobId: randomUUID(),
    signal: AbortSignal.timeout(40_000),
    fixture: false,
  });
  assert.equal((await fresh()).mountpoints.length, 0);
  cases.push("host-namespace-transient-service-unmounts-only-the-exact-confirmed-mount");
  await run("mount", ["-t", "ext4", "-o", "ro", "--", loop, point]);
  const writable = await execute({ action: "mount", persistent: false });
  assert.equal(writable.job.state, "succeeded", JSON.stringify(writable.job));
  const mounted = await fresh();
  assert(mounted.managed && !mounted.readOnly && mounted.mountpoints.length === 1);
  assert.equal((await stat(mounted.mountpoints[0]!)).uid, 1000);
  await run("setpriv", [
    "--reuid=1000",
    "--regid=1000",
    "--clear-groups",
    "/usr/bin/touch",
    join(mounted.mountpoints[0]!, "written-by-linked-owner"),
  ]);
  cases.push("soft-read-only-volume-mounts-writable-for-linked-account-with-real-user-write");
  const unmounted = await execute({ action: "unmount" });
  assert.equal(unmounted.job.state, "succeeded", JSON.stringify(unmounted.job));
  assert.equal((await fresh()).mountpoints.length, 0);
  cases.push("managed-volume-unmount-reuses-owned-systemd-unit-lifecycle");
  await run("blockdev", ["--setro", loop]);
  await run("mount", ["-t", "ext4", "-o", "ro", "--", loop, point]);
  const protectedNode = await fresh();
  assert(protectedNode.writeProtected);
  assert(!protectedNode.actions.includes("format") && !protectedNode.actions.includes("mount"));
  await assert.rejects(
    utility.plan({ action: "format", targetId: protectedNode.id, filesystem: "ext4" }, actor),
    /DISK_WRITE_PROTECTED/,
  );
  assert.equal((await execute({ action: "unmount" })).job.state, "succeeded");
  cases.push("device-read-only-is-never-cleared-and-format-is-denied-while-safe-unmount-works");
  await writeFile(
    "/tmp/everyos-disk-mount-qualification.json",
    JSON.stringify(
      {
        format: "everyos-disk-mount-qualification/1",
        status: "passed",
        architecture: process.arch,
        verifiedAt: new Date().toISOString(),
        source:
          "real native Linux operations on newly allocated disposable loops; no owner disk targets accepted",
        cases,
      },
      null,
      2,
    ) + "\n",
  );
  process.stdout.write(`Passed ${cases.length} real external-mount scenarios.\n`);
} finally {
  await opened?.close();
  for (const volume of (await disks.list()).disks
    .flatMap((d) => d.volumes)
    .filter((v) => v.managed && v.mountpoints.some((p) => p.startsWith(mountRoot + "/"))))
    if (volume.uuid) await disks.unmount(volume.uuid);
  await run("umount", ["--", point]).catch(() => undefined);
  await run("losetup", ["--detach", loop]);
  await rm(root, { recursive: true, force: true });
  await rm(mountRoot, { recursive: true, force: true });
}
