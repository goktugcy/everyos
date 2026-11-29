import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";

/** Internal native qualification only; no API accepts a fixture or an existing device target. */
export async function verifiedDiskLoops(fixture?: {
  root: string;
  devices: string[];
}): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (!fixture) return allowed;
  const root = await realpath(fixture.root);
  const rootInfo = await lstat(root);
  if (
    root !== fixture.root ||
    !root.startsWith("/tmp/everyos-disk-utility-") ||
    rootInfo.uid !== 0 ||
    (rootInfo.mode & 0o077) !== 0 ||
    (await readFile(join(root, ".disposable-disk-fixture"), "utf8")).trim() !==
      "EveryOS disposable disk images"
  )
    throw new Error("DISK_FIXTURE_UNSAFE");
  for (const path of fixture.devices) {
    if (!/^\/dev\/loop\d+$/.test(path)) throw new Error("DISK_FIXTURE_UNSAFE");
    const kernel = basename(path);
    const backing = await readFile(`/sys/class/block/${kernel}/loop/backing_file`, "utf8");
    const actual = await realpath(backing.trim());
    const info = await lstat(actual);
    if (!actual.startsWith(root + "/") || !info.isFile() || info.uid !== 0 || info.nlink !== 1)
      throw new Error("DISK_FIXTURE_UNSAFE");
    allowed.add(kernel);
  }
  return allowed;
}
