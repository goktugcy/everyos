import { statfs } from "node:fs/promises";
import type { DiskList, DiskVolume, StorageUsage } from "@everyos/shared";
import { readTextOrNull } from "../fs-utils.ts";
import { hostPath, REAL_HOST, type HostPaths } from "../host-paths.ts";
import { parseMounts, type MountEntry } from "../linux/procfs.ts";

const STATFS_TIMEOUT_MS = 2_000;
/** Mounts that did not answer statfs in time (e.g. an offline NAS) are skipped for a while. */
const unresponsive = new Map<string, number>();
const UNRESPONSIVE_BACKOFF_MS = 5 * 60_000;

async function usage(
  mount: MountEntry,
  now: number,
  metadata: DiskVolume | undefined,
  path: string,
): Promise<StorageUsage["mounts"][number]> {
  const writeProtected = metadata?.writeProtected ?? false;
  const base = { ...mount, writeProtected, readOnly: mount.readOnly || writeProtected };
  const unavailable = (
    accessError: "permission-denied" | "unavailable",
  ): StorageUsage["mounts"][number] => ({
    ...base,
    accessError,
    totalBytes: metadata?.sizeBytes || null,
    usedBytes: null,
    availableBytes: null,
    inodesTotal: null,
    inodesFree: null,
  });
  const skippedAt = unresponsive.get(mount.mountpoint);
  if (skippedAt !== undefined && now - skippedAt < UNRESPONSIVE_BACKOFF_MS)
    return unavailable("unavailable");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stats = await Promise.race([
      statfs(path),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("statfs timeout")), STATFS_TIMEOUT_MS);
      }),
    ]);
    unresponsive.delete(mount.mountpoint);
    const blockSize = stats.frsize || stats.bsize;
    const total = stats.blocks * blockSize;
    if (total <= 0) return unavailable("unavailable");
    return {
      ...base,
      accessError: null,
      totalBytes: total,
      usedBytes: Math.max(0, (stats.blocks - stats.bfree) * blockSize),
      availableBytes: stats.bavail * blockSize,
      inodesTotal: stats.files,
      inodesFree: stats.ffree,
    };
  } catch (error) {
    if ((error as Error).message === "statfs timeout") unresponsive.set(mount.mountpoint, now);
    const code = (error as NodeJS.ErrnoException).code;
    return unavailable(code === "EACCES" || code === "EPERM" ? "permission-denied" : "unavailable");
  } finally {
    clearTimeout(timer);
  }
}

/** Mounted data filesystems with their capacity. Pseudo filesystems are excluded. */
export async function collectStorage(
  options: {
    paths?: HostPaths;
    now?: () => number;
    /** Public block metadata supplied by the root agent, independent of directory access. */
    disks?: () => Promise<DiskList>;
  } = {},
): Promise<StorageUsage> {
  const paths = options.paths ?? REAL_HOST;
  const now = (options.now ?? Date.now)();
  const metadata = await options.disks?.().catch(() => null);
  const volumes = metadata?.source === "host" ? metadata.disks.flatMap((disk) => disk.volumes) : [];
  const mounts: MountEntry[] =
    paths.platform === "linux"
      ? parseMounts(
          (await readTextOrNull(hostPath(paths, "/proc/1/mounts"), 512 * 1024)) ??
            (await readTextOrNull(hostPath(paths, "/proc/mounts"), 512 * 1024)) ??
            "",
        )
      : [{ device: "root", mountpoint: "/", fsType: "apfs", readOnly: false }];
  const results: StorageUsage["mounts"] = [];
  // Sequential on purpose: a hung network mount must not occupy several libuv threads.
  for (const mount of mounts.slice(0, 256)) {
    const volume = volumes.find((v) => v.mountpoints.includes(mount.mountpoint));
    const entry = await usage(mount, now, volume, hostPath(paths, mount.mountpoint));
    if (entry.totalBytes === null || entry.totalBytes > 0) results.push(entry);
  }
  return { source: "host", mounts: results };
}
