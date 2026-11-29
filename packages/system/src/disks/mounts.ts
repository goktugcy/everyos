import { realpath } from "node:fs/promises";

export interface DiskMount {
  deviceNumber: string;
  mountpoint: string;
  readOnly: boolean;
  device: string;
  fsType: string;
}

/** Host mount identities survive /dev aliases and escaped paths. Last mount on a path wins. */
export function parseDiskMounts(table: string): DiskMount[] {
  const mounts = new Map<string, DiskMount>();
  for (const line of table.split("\n")) {
    const fields = line.split(" ");
    const separator = fields.indexOf("-");
    if (separator < 6 || !/^\d+:\d+$/.test(fields[2] ?? "") || !fields[4]) continue;
    const mountpoint = fields[4].replace(/\\([0-7]{3})/g, (_, octal: string) =>
      String.fromCharCode(parseInt(octal, 8)),
    );
    mounts.set(mountpoint, {
      deviceNumber: fields[2]!,
      device: (fields[separator + 2] ?? "").replace(/\\([0-7]{3})/g, (_, octal: string) =>
        String.fromCharCode(parseInt(octal, 8)),
      ),
      fsType: fields[separator + 1] ?? "",
      mountpoint,
      readOnly: [fields[5], fields[separator + 3]].some((value) =>
        (value ?? "").split(",").includes("ro"),
      ),
    });
  }
  return [...mounts.values()];
}

export async function resolveDiskMountSources(table: string): Promise<Map<string, string>> {
  const sources = [
    ...new Set(
      parseDiskMounts(table)
        .map((m) => m.device)
        .filter((path) => path.startsWith("/dev/")),
    ),
  ].slice(0, 1024);
  return new Map(
    await Promise.all(
      sources.map(async (path) => [path, await realpath(path).catch(() => path)] as const),
    ),
  );
}
