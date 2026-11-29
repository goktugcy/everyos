import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Exec from "../exec.ts";

vi.mock("../exec.ts", async (original) => ({
  ...(await original<typeof Exec>()),
  findExecutable: vi.fn((name: string) => Promise.resolve(`/usr/bin/${name}`)),
  runCommand: vi.fn(),
}));
import { runCommand } from "../exec.ts";
import { createDiskManager, escapeUnitPath } from "./disks.ts";

const roots: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(mountinfo = "") {
  const root = mkdtempSync(join(tmpdir(), "everyos-disk-manager-"));
  roots.push(root);
  const mountTable = join(root, "mountinfo");
  writeFileSync(mountTable, mountinfo);
  vi.mocked(runCommand).mockImplementation((file) =>
    Promise.resolve(
      file.endsWith("lsblk")
        ? JSON.stringify({
            blockdevices: [
              {
                name: "sda",
                type: "disk",
                size: 32000,
                ro: 1,
                children: [
                  {
                    name: "sda1",
                    type: "part",
                    size: 31000,
                    uuid: "ABCD-1234",
                    fstype: "ext4",
                    "maj:min": "8:1",
                    ro: 0,
                    mountpoints: [],
                  },
                ],
              },
            ],
          })
        : "",
    ),
  );
  const mountRoot = join(root, "disks");
  const runtimeUnitDir = join(root, "run");
  const manager = createDiskManager({
    mountRoot,
    runtimeUnitDir,
    unitDir: join(root, "etc"),
    mountTable,
  });
  return { manager, mountRoot, runtimeUnitDir };
}

describe("privileged disk metadata and protected mounts", () => {
  it("mounts a protected device explicitly read-only without attempting to remove protection", async () => {
    const { manager, mountRoot, runtimeUnitDir } = fixture();
    await manager.mount("ABCD-1234", false, null);
    const content = readFileSync(
      join(runtimeUnitDir, `${escapeUnitPath(`${mountRoot}/ABCD-1234`)}.mount`),
      "utf8",
    );
    expect(content).toContain("Options=nodev,nosuid,noexec,noatime,nofail,ro\n");
    expect(vi.mocked(runCommand).mock.calls.some(([, args]) => args.includes("start"))).toBe(true);
  });

  it("detects an external mount by device number and refuses changing it", async () => {
    const { manager } = fixture(
      "90 1 8:1 / /media/USB\\040Disk ro - ext4 /dev/disk/by-uuid/ABCD-1234 ro",
    );
    const list = await manager.list();
    expect(list.disks[0]!.volumes[0]).toMatchObject({
      managed: false,
      readOnly: true,
      writeProtected: true,
      mountpoints: ["/media/USB Disk"],
      sizeBytes: 31000,
    });
    await expect(manager.mount("ABCD-1234", true, null)).rejects.toMatchObject({
      kind: "mounted-elsewhere",
    });
    expect(vi.mocked(runCommand).mock.calls.every(([file]) => file.endsWith("lsblk"))).toBe(true);
  });
});

describe("duplicate file system identities", () => {
  it("rejects mounting a UUID shared by cloned disks before any mount command", async () => {
    const { manager } = fixture();
    vi.mocked(runCommand).mockResolvedValue(
      JSON.stringify({
        blockdevices: ["sda", "sdb"].map((name) => ({
          name,
          type: "disk",
          size: 32000,
          fstype: "ext4",
          uuid: "ABCD-1234",
          mountpoints: [],
        })),
      }),
    );
    await expect(manager.mount("ABCD-1234", false, null)).rejects.toMatchObject({
      kind: "ambiguous-uuid",
    });
    expect(vi.mocked(runCommand).mock.calls.every(([file]) => file.endsWith("lsblk"))).toBe(true);
  });
});
