import { describe, expect, it } from "vitest";
import { utilityMounts } from "./disk-utility-mounts.ts";

describe("external disk mount boundaries", () => {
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
