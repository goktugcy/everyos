/** Native integration: only explicit loop devices backed by fresh, marked disposable images. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DiskUtility } from "../apps/agent/src/disk-utility.ts";
import {
  createAptManager,
  createDiskManager,
  findExecutable,
  runCommand,
} from "../packages/system/src/index.ts";
import { createLogger } from "../packages/logger/src/index.ts";
import { DiskUtilitySnapshotSchema } from "../packages/shared/src/schemas/disk-utility.ts";
import type { Actor } from "../packages/agent-protocol/src/index.ts";
import type {
  DiskUtilityJob,
  DiskUtilityRequest,
  UtilityFilesystem,
} from "../packages/shared/src/disk-utility.ts";

const [root, first, second] = process.argv.slice(2);
assert(process.platform === "linux" && process.getuid?.() === 0);
assert(
  root && root.startsWith("/tmp/everyos-disk-utility-") && first && second && first !== second,
);
assert.equal(
  (await readFile(join(root, ".disposable-disk-fixture"), "utf8")).trim(),
  "EveryOS disposable disk images",
);
const actor: Actor = {
  kind: "user",
  userId: "disk-native-qualification",
  username: "fixture",
  role: "admin",
  sessionId: "fixture-session",
};
const stateDir = join(root, "agent");
const utility = new DiskUtility({
  mode: "production",
  stateDir,
  fixture: { root, devices: [first, second] },
  disks: createDiskManager({
    mountRoot: join(root, "mounts"),
    unitDir: join(root, "units"),
    runtimeUnitDir: join(root, "runtime-units"),
  }),
  apt: createAptManager(),
  logger: createLogger({ name: "disk-native-qualification", level: "info", format: "json" }),
  dockerPaths: () => Promise.resolve({ paths: ["/var/lib/docker"], known: true }),
});
const results: Array<{ name: string; job?: DiskUtilityJob; detail?: unknown }> = [];
async function snapshot() {
  return DiskUtilitySnapshotSchema.parse(await utility.inspect(actor));
}
async function target(path: string) {
  const node = (await snapshot()).devices.find((d) => d.path === path);
  assert(node, `Missing device ${path}`);
  return node;
}
async function wait(initial: DiskUtilityJob) {
  const deadline = Date.now() + 180_000;
  let job = initial;
  while (job.state === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    job = utility.job(job.id, actor);
  }
  assert.notEqual(job.state, "running", JSON.stringify(job));
  return job;
}
async function run(name: string, path: string, request: Omit<DiskUtilityRequest, "targetId">) {
  const node = await target(path);
  assert(node.actions.includes(request.action), `${name}: ${JSON.stringify(node)}`);
  const plan = await utility.plan({ ...request, targetId: node.id }, actor);
  await assert.rejects(
    utility.start({ id: plan.id, confirmation: "wrong target", acknowledged: true }, actor, null),
    /DISK_CONFIRMATION_REQUIRED/,
  );
  const job = await wait(
    await utility.start(
      { id: plan.id, confirmation: plan.confirmation, acknowledged: true },
      actor,
      null,
    ),
  );
  results.push({ name, job });
  assert(["succeeded", "warning"].includes(job.state), `${name}: ${JSON.stringify(job)}`);
  return job;
}
async function checksum(path: string, size: number) {
  const fd = await open(path, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(4 * 1024 ** 2);
  let offset = 0;
  try {
    while (offset < size) {
      const read = await fd.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
      assert(read.bytesRead);
      hash.update(buffer.subarray(0, read.bytesRead));
      offset += read.bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await fd.close();
  }
}

const initial = await snapshot();
assert(initial.devices.some((d) => d.protected && d.actions.length === 0));
assert(
  initial.dependencies.every((d) => d.available),
  JSON.stringify(initial.dependencies),
);
results.push({ name: "system-storage-protected" });
const blockdev = await findExecutable("blockdev");
assert(blockdev);
await runCommand(blockdev, ["--setro", first]);
try {
  const protectedNode = await target(first);
  assert(protectedNode.writeProtected);
  await assert.rejects(
    utility.plan({ action: "format", targetId: protectedNode.id, filesystem: "ext4" }, actor),
    /DISK_WRITE_PROTECTED/,
  );
  results.push({ name: "write-protection-refused" });
} finally {
  await runCommand(blockdev, ["--setrw", first]);
}
const originalHash = await checksum(first, (await target(first)).sizeBytes);
const benchmark = await run("read-only-benchmark", first, { action: "benchmark" });
assert(
  typeof benchmark.result.sequentialBytesPerSecond === "number" &&
    benchmark.result.sequentialBytesPerSecond > 0,
);
assert.equal(await checksum(first, (await target(first)).sizeBytes), originalHash);
for (const fs of ["ext4", "exfat", "vfat", "ntfs", "xfs", "btrfs"] as UtilityFilesystem[]) {
  await run(`format-${fs}`, first, { action: "format", filesystem: fs, label: "FIXTURE" });
  assert.equal((await target(first)).fsType, fs);
  await run(`label-${fs}`, first, { action: "label", label: "RENAMED" });
  assert.equal((await target(first)).label, "RENAMED");
  await run(`check-${fs}`, first, { action: "check" });
  if ((await target(first)).actions.includes("repair"))
    await run(`repair-${fs}`, first, { action: "repair" });
}
await run("create-gpt", first, { action: "table", table: "gpt" });
assert.equal((await target(first)).table, "gpt");
await run("create-partition", first, {
  action: "partition-create",
  startBytes: 1024 ** 2,
  sizeBytes: 512 * 1024 ** 2,
});
let partition =
  (await snapshot()).devices.find(
    (n) => n.parentId === initial.devices.find((n) => n.path === first)?.id && n.kind === "part",
  ) ?? (await snapshot()).devices.find((n) => n.path === first + "p1");
assert(partition);
await run("format-ext4-partition", partition.path, {
  action: "format",
  filesystem: "ext4",
  label: "PARTITION",
});
await run("shrink-ext4", partition.path, {
  action: "partition-resize",
  sizeBytes: 384 * 1024 ** 2,
});
assert.equal((await target(partition.path)).sizeBytes, 384 * 1024 ** 2);
await run("grow-ext4", partition.path, { action: "partition-resize", sizeBytes: 512 * 1024 ** 2 });
await run("check-resized-ext4", partition.path, { action: "check" });
await run("format-ntfs-partition", partition.path, {
  action: "format",
  filesystem: "ntfs",
  label: "PARTITION",
});
await run("shrink-ntfs", partition.path, {
  action: "partition-resize",
  sizeBytes: 384 * 1024 ** 2,
});
assert(!(await target(partition.path)).actions.includes("partition-resize"));
results.push({ name: "dirty-ntfs-resize-hidden" });
await run("recreate-clean-ntfs", partition.path, {
  action: "format",
  filesystem: "ntfs",
  label: "CLEAN",
});
await run("grow-ntfs", partition.path, { action: "partition-resize", sizeBytes: 512 * 1024 ** 2 });
await run("delete-partition", partition.path, { action: "partition-delete" });
assert(!(await snapshot()).devices.some((d) => d.path === partition!.path));
await run("create-mbr", first, { action: "table", table: "dos" });
assert.equal((await target(first)).table, "dos");
await run("mbr-partition", first, {
  action: "partition-create",
  startBytes: 1024 ** 2,
  sizeBytes: 512 * 1024 ** 2,
});
partition = (await snapshot()).devices.find((n) => n.path === first + "p1");
assert(partition);
await run("delete-mbr-partition", partition.path, { action: "partition-delete" });
await run("source-filesystem", first, {
  action: "format",
  filesystem: "ext4",
  label: "CLONE_SOURCE",
});
const source = await target(first);
const imageJob = await run("create-raw-image", first, {
  action: "image-create",
  imageName: "Qualification image",
});
const imageId = imageJob.result.imageId;
assert(typeof imageId === "string");
assert.equal(
  (await snapshot()).images.find((i) => i.id === imageId)?.sha256,
  imageJob.result.sha256,
);
await run("clone-whole-disk", second, { action: "clone", sourceId: source.id });
assert.equal(await checksum(second, source.sizeBytes), imageJob.result.sha256);
await run("restore-raw-image", second, { action: "image-restore", imageId });
assert.equal(await checksum(second, source.sizeBytes), imageJob.result.sha256);
const imagePath = join(stateDir, "images", `${imageId}.img`);
const saved = await open(imagePath, "r+");
const corrupt = Buffer.alloc(1);
await saved.read(corrupt, 0, 1, 0);
corrupt[0] = corrupt[0]! ^ 0xff;
await saved.write(corrupt, 0, 1, 0);
await saved.close();
const destination = await target(second);
const plan = await utility.plan(
  { action: "image-restore", targetId: destination.id, imageId },
  actor,
);
const badRestore = await wait(
  await utility.start(
    { id: plan.id, confirmation: plan.confirmation, acknowledged: true },
    actor,
    null,
  ),
);
assert.equal(badRestore.error, "DISK_IMAGE_CHECKSUM_FAILED");
assert.equal(badRestore.partial, false);
assert.equal(await checksum(second, source.sizeBytes), imageJob.result.sha256);
results.push({ name: "corrupt-image-refused-before-write", job: badRestore });
const cancelPlan = await utility.plan(
  { action: "image-create", targetId: (await target(first)).id, imageName: "Cancelled image" },
  actor,
);
const active = await utility.start(
  { id: cancelPlan.id, confirmation: cancelPlan.confirmation, acknowledged: true },
  actor,
  null,
);
await assert.rejects(
  utility.exclusive(() => Promise.resolve()),
  /DISK_BUSY/,
);
utility.cancel(active.id, actor);
const cancelled = await wait(active);
assert.equal(cancelled.state, "cancelled");
results.push({ name: "writer-lock-and-safe-image-cancellation", job: cancelled });
await writeFile(
  join(root, "qualification.json"),
  JSON.stringify(
    {
      architecture: process.arch,
      platform: process.platform,
      source: "real-disposable-loop-devices",
      devices: [first, second],
      tests: results,
      passed: results.length,
      finishedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({ qualification: "passed", architecture: process.arch, tests: results.length }),
);
