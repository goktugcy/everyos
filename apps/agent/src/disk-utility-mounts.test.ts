import { afterEach, describe, expect, it, vi } from "vitest";
import { utilityMounts, unmountWorkerInactive } from "./disk-utility-mounts.ts";
const tool = vi.hoisted(() => vi.fn<() => Promise<{ code: number; output: string }>>());
vi.mock("./disk-utility-runner.ts", () => ({ runUtilityTool: tool }));
afterEach(() => tool.mockReset());

describe("external disk mount boundaries", () => {
  it.each([
    ["LoadState=loaded\nActiveState=failed\n", false],
    ["LoadState=loaded\nActiveState=inactive\n", false],
    ["LoadState=loaded\nActiveState=deactivating\n", false],
    ["LoadState=not-found\nActiveState=inactive\n", true],
  ])(
    "releases a recovery hold only after the transient unit is unloaded (%s)",
    async (output, cleared) => {
      tool.mockResolvedValue({ code: 0, output });
      expect(
        await unmountWorkerInactive(
          new Map(),
          "everyos-disk-unmount-123e4567-e89b-42d3-a456-426614174000-42",
        ),
      ).toBe(cleared);
    },
  );
  it("decodes real paths and binds each target to the complete kernel mount record", () => {
    const line = "45 1 8:1 / /media/My\\040Disk ro,nosuid shared:2 - ext4 /dev/sdb1 ro";
    expect(utilityMounts(line)).toEqual([{ id: "45", path: "/media/My Disk", line, safe: true }]);
  });
  it.each([
    "/",
    "/home/person",
    "/run",
    "/run/credentials",
    "/etc/config",
    "/dev/data",
    "/opt/service",
  ])("refuses system mount %s", (path) => {
    expect(utilityMounts(`45 1 8:1 / ${path} rw - ext4 /dev/sdb1 rw`)[0]?.safe).toBe(false);
  });
  it("allows normal desktop hotplug locations without permitting subvolume binds", () => {
    expect(utilityMounts("45 1 8:1 / /run/media/person/USB rw - ext4 /dev/sdb1 rw")[0]?.safe).toBe(
      true,
    );
    expect(utilityMounts("45 1 8:1 /subvolume /media/USB rw - btrfs /dev/sdb1 rw")[0]?.safe).toBe(
      false,
    );
  });
});
