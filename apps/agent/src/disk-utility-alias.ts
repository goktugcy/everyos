import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, lstat, type FileHandle } from "node:fs/promises";
import {
  verifyUtilityIdentity,
  type InternalDevice,
  type UtilityTools,
} from "./disk-utility-inventory.ts";
import { runUtilityTool } from "./disk-utility-runner.ts";

/**
 * The linear target claims the physical device exclusively. Filesystem tools can then take
 * their own exclusive claims on the alias without disabling their mounted-device safeguards.
 */
export async function withUtilityAlias<T>(
  node: InternalDevice,
  tools: UtilityTools,
  options: {
    jobId: string;
    signal: AbortSignal;
    remember: (name: string, uuid: string) => Promise<void>;
  },
  run: (handle: FileHandle, path: string) => Promise<T>,
): Promise<T> {
  if (
    !Number.isSafeInteger(node.sizeBytes) ||
    node.sizeBytes <= 0 ||
    node.sizeBytes % 512 ||
    !/^\d+:\d+$/.test(node.deviceNumber)
  )
    throw new Error("DISK_ISOLATION_UNSAFE");
  await verifyUtilityIdentity(node);
  const suffix = randomUUID();
  const name = `everyos-disk-${suffix}`;
  const uuid = `EVERYOS-DISK-${options.jobId}-${suffix}`;
  await options.remember(name, uuid);
  const result = await runUtilityTool(
    tools,
    "dmsetup",
    [
      "--noudevrules",
      "--noudevsync",
      "create",
      name,
      "--uuid",
      uuid,
      "--table",
      `0 ${Math.floor(node.sizeBytes / 512)} linear ${node.deviceNumber} 0`,
    ],
    { signal: options.signal, timeoutMs: 10_000 },
  );
  if (result.code !== 0) throw new Error("DISK_ISOLATION_FAILED");
  const path = `/dev/mapper/${name}`;
  let handle: FileHandle | undefined;
  try {
    await runUtilityTool(tools, "dmsetup", ["mknodes", name], {
      signal: options.signal,
      timeoutMs: 10_000,
    });
    const info = await lstat(path);
    // dmsetup creates a symlink itself; real device identity is checked through fstat below.
    if (!info.isSymbolicLink() && !info.isBlockDevice()) throw new Error("DISK_ISOLATION_FAILED");
    handle = await open(path, constants.O_RDWR | constants.O_NONBLOCK);
    if (!(await handle.stat()).isBlockDevice()) throw new Error("DISK_ISOLATION_FAILED");
    await verifyUtilityIdentity(node);
    // Kernel cleanup also runs when the agent or its child exits unexpectedly.
    await runUtilityTool(tools, "dmsetup", ["remove", "--deferred", name], {
      signal: AbortSignal.timeout(10_000),
      timeoutMs: 10_000,
    });
    return await run(handle, path);
  } finally {
    await handle?.close();
    // No force removal: an unexpected holder is a safety failure, never a reason to tear it down.
    await runUtilityTool(tools, "dmsetup", ["remove", "--retry", name], {
      signal: AbortSignal.timeout(10_000),
      timeoutMs: 10_000,
      ok: [0, 1],
    });
  }
}

export async function cleanupUtilityAlias(tools: UtilityTools, name: string, uuid: string) {
  if (
    !/^everyos-disk-[a-f0-9-]{36}$/.test(name) ||
    !/^EVERYOS-DISK-[a-f0-9-]{36}-[a-f0-9-]{36}$/.test(uuid)
  )
    throw new Error("DISK_STATE_UNSAFE");
  const signal = AbortSignal.timeout(10_000);
  const result = await runUtilityTool(
    tools,
    "dmsetup",
    ["info", "--columns", "--noheadings", "--options", "uuid", name],
    { signal, timeoutMs: 10_000, ok: [0, 1] },
  );
  if (result.code === 1) return;
  if (result.output.trim() !== uuid) throw new Error("DISK_ISOLATION_UNSAFE");
  await runUtilityTool(tools, "dmsetup", ["remove", name], { signal, timeoutMs: 10_000 });
}
