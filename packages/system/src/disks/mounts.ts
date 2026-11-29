export interface DiskMount {
  deviceNumber: string;
  mountpoint: string;
  readOnly: boolean;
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
      mountpoint,
      readOnly: [fields[5], fields[separator + 3]].some((value) =>
        (value ?? "").split(",").includes("ro"),
      ),
    });
  }
  return [...mounts.values()];
}
