import { readFile } from "node:fs/promises";
import { isSystemMount } from "@everyos/system";
import { parseDiskMounts } from "../../../packages/system/src/disks/mounts.ts";
import { runUtilityTool } from "./disk-utility-runner.ts";
import type { UtilityTools } from "./disk-utility-inventory.ts";

export interface UtilityMount {
  id: string;
  path: string;
  line: string;
  safe: boolean;
}

export function utilityMounts(table: string): UtilityMount[] {
  const points = parseDiskMounts(table);
  return points.map((point) => {
    const line = table.split("\n").findLast((entry) => {
      const fields = entry.split(" ");
      return decode(fields[4] ?? "") === point.mountpoint;
    })!;
    const fields = line.split(" ");
    const path = point.mountpoint;
    return {
      id: fields[0]!,
      path,
      line,
      safe:
        /^\d+$/.test(fields[0]!) &&
        fields[3] === "/" &&
        path.startsWith("/") &&
        !/[\p{Cc}]/u.test(path) &&
        !isSystemMount(path) &&
        !points.some((other) => other.mountpoint.startsWith(path + "/")) &&
        table.split("\n").filter((entry) => decode(entry.split(" ")[4] ?? "") === path).length ===
          1,
    };
  });
}
const decode = (value: string) =>
  value.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));

// Run in PID 1's namespace. Never invoke filesystem helpers or use lazy/forced unmounting.
export const UNMOUNT_VOLUME = `import json, os, re, subprocess, sys
expected = json.loads(sys.argv[1])
assert os.geteuid() == 0
current, host = os.stat('/proc/self/ns/mnt'), os.stat('/proc/1/ns/mnt')
assert (current.st_dev, current.st_ino) == (host.st_dev, host.st_ino)
def decode(value):
    return re.sub(r'\\\\([0-7]{3})', lambda m: chr(int(m[1], 8)), value)
lines = open('/proc/self/mountinfo').read().splitlines()
path = expected['path']
matches = [line for line in lines if decode(line.split(' ')[4]) == path]
if matches != [expected['line']] or os.path.realpath(path) != path:
    sys.exit('DISK_MOUNT_CHANGED')
fields = matches[0].split(' ')
if fields[3] != '/' or path == '/' or any(decode(line.split(' ')[4]).startswith(path + '/') for line in lines):
    sys.exit('DISK_MOUNT_UNSUPPORTED')
result = subprocess.run([sys.argv[2], '--internal-only', '--no-canonicalize', '--', path], timeout=20, capture_output=True, text=True)
if result.returncode:
    sys.stderr.write(result.stderr[-8192:])
    sys.exit('DISK_UNMOUNT_BUSY')
if any(line.split(' ')[0] == expected['id'] for line in open('/proc/self/mountinfo').read().splitlines()):
    sys.exit('DISK_MOUNT_CHANGED')
`;

export async function unmountUtilityVolume(
  mount: UtilityMount,
  tools: UtilityTools,
  options: {
    jobId: string;
    signal: AbortSignal;
    fixture: boolean;
    remember?: (unit: string | null) => Promise<void>;
  },
): Promise<void> {
  if (!mount.safe) throw new Error("DISK_MOUNT_UNSUPPORTED");
  if (
    !utilityMounts(await readFile("/proc/1/mountinfo", "utf8")).some((m) => m.line === mount.line)
  )
    throw new Error("DISK_MOUNT_CHANGED");
  const args = ["-c", UNMOUNT_VOLUME, JSON.stringify(mount), tools.get("umount")!];
  const unit = `everyos-disk-unmount-${options.jobId}-${mount.id}`;
  if (!options.fixture) await options.remember?.(unit);
  try {
    await runUtilityTool(
      tools,
      options.fixture ? "python3" : "systemd-run",
      options.fixture
        ? args
        : [
            "--quiet",
            "--wait",
            "--collect",
            "--service-type=exec",
            `--unit=${unit}`,
            "--property=RuntimeMaxSec=30",
            "--property=PrivateMounts=no",
            "--",
            tools.get("python3")!,
            ...args,
          ],
      { signal: options.signal, timeoutMs: 40_000 },
    );
    if (!options.fixture) await options.remember?.(null);
  } catch (error) {
    if (!options.fixture) {
      await runUtilityTool(tools, "systemctl", ["stop", unit], {
        signal: AbortSignal.timeout(15_000),
        timeoutMs: 15_000,
      }).catch(() => undefined);
      if (!(await unmountWorkerInactive(tools, unit)))
        throw new Error("DISK_MOUNT_WORKER_PENDING", { cause: error });
      await options.remember?.(null);
    }
    const output = (error as { output?: string }).output ?? "";
    const reason = ["DISK_MOUNT_CHANGED", "DISK_MOUNT_UNSUPPORTED", "DISK_UNMOUNT_BUSY"].find(
      (code) => output.includes(code),
    );
    if (reason) throw Object.assign(new Error(reason), { output });
    throw error;
  }
}

export async function unmountWorkerInactive(tools: UtilityTools, unit: string): Promise<boolean> {
  if (!/^everyos-disk-unmount-[a-f0-9-]{36}-\d+$/.test(unit)) return false;
  try {
    const state = await runUtilityTool(
      tools,
      "systemctl",
      ["show", "--property=ActiveState", "--property=LoadState", unit],
      { signal: AbortSignal.timeout(5_000), timeoutMs: 5_000, ok: [0, 1, 3, 4] },
    );
    // --collect units unload only after their processes are gone (systemd.unit GC rules).
    return (
      /^ActiveState=inactive$/m.test(state.output) && /^LoadState=not-found$/m.test(state.output)
    );
  } catch {
    return false;
  }
}
