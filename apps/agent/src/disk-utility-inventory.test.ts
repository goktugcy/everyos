import { describe, expect, it } from "vitest";
import { DiskUtilitySnapshotSchema, DiskUtilityRequestSchema } from "@everyos/shared/schemas";
import { DISK_UTILITY_OPERATIONS } from "./../../../packages/agent-protocol/src/disk-utility-operations.ts";
import {
  parseUtilityDevices,
  protectUtilityStorage,
  utilityActions,
  utilityView,
  parseSanitizeStatus,
  UTILITY_DEPENDENCIES,
} from "./disk-utility-inventory.ts";

const MIB = 1024 ** 2;
const tools = new Map<string, string>(
  Object.values(UTILITY_DEPENDENCIES).flatMap((d) =>
    d.tools.map((name) => [name, `/usr/sbin/${name}`] as const),
  ),
);
tools.set("systemctl", "/usr/bin/systemctl");
for (const tool of ["systemd-run", "python3", "umount"]) tools.set(tool, `/usr/bin/${tool}`);
const raw = () => ({
  blockdevices: [
    {
      name: "sda",
      kname: "sda",
      type: "disk",
      size: 1024 * MIB,
      "log-sec": 512,
      "maj:min": "8:0",
      pttype: "gpt",
      children: [
        {
          name: "sda1",
          type: "part",
          size: 512 * MIB,
          start: 2048,
          "maj:min": "8:1",
          fstype: "ext4",
          uuid: "fixture-uuid",
        },
      ],
    },
  ],
});
function nodes() {
  const result = parseUtilityDevices(raw(), "");
  for (const node of result) node.diskseq = "10";
  return result;
}
const mount = (number: string, path: string, fs = "ext4", source = "/dev/sda1") =>
  `20 1 ${number} / ${path} rw - ${fs} ${source} rw`;

describe("disk utility protection and capability discovery", () => {
  it("never bypasses a read-only partition by writing its whole parent disk", () => {
    const result = nodes();
    result[1]!.writeProtected = true;
    result[1]!.readOnly = true;
    utilityActions(result, tools, true, new Set(["ext4"]));
    expect(result[0]!.actions).not.toContain("format");
    expect(result[0]!.actions).not.toContain("table");
    expect(result[0]!.actions).not.toContain("erase");
    expect(result[0]!.actions).toContain("benchmark");
    expect(result[0]!.limitations).toContain("family-read-only");
  });
  it("hides mount operations on hosts without systemd", () => {
    const result = nodes();
    result[1]!.managed = true;
    utilityActions(result, tools, true, new Set(["ext4"]), true, false);
    expect(result[1]!.actions).not.toContain("mount");
    expect(result[1]!.actions).not.toContain("unmount");
    expect(result[0]!.actions).not.toContain("eject");
  });

  it("lists read-only physical disks and partitions with capacities and hides writes", () => {
    const input = raw();
    input.blockdevices[0]!.children[0]!.fstype = "ext4";
    const result = parseUtilityDevices(
      { blockdevices: [{ ...input.blockdevices[0], ro: true }] },
      "",
    );
    for (const node of result) node.diskseq = "10";
    utilityActions(result, tools, true, new Set(["ext4"]));
    expect(result).toHaveLength(2);
    expect(result[1]).toMatchObject({ sizeBytes: 512 * MIB, writeProtected: true, readOnly: true });
    expect(result[1]!.actions).toEqual(
      expect.arrayContaining(["check", "benchmark", "image-create", "mount"]),
    );
    expect(result[1]!.actions).not.toContain("format");
    expect(result[1]!.formats).toEqual([]);
  });
  it("distinguishes a read-only external mount from block-device write protection", () => {
    const result = parseUtilityDevices(
      raw(),
      mount("8:1", "/media/external").replace(" rw -", " ro -"),
    );
    expect(result[1]).toMatchObject({
      readOnly: true,
      writeProtected: false,
      mountpoints: ["/media/external"],
    });
  });
  it("offers confirmed preparation for externally mounted volumes, including soft read-only mounts", () => {
    for (const readOnly of [false, true]) {
      const result = parseUtilityDevices(
        raw(),
        mount("8:1", "/media/external").replace(" rw -", readOnly ? " ro -" : " rw -"),
      );
      for (const node of result) node.diskseq = "10";
      utilityActions(result, tools, true, new Set(["ext4"]));
      expect(result[0]!.actions).toContain("format");
      expect(result[1]!.actions).toEqual(expect.arrayContaining(["format", "mount", "unmount"]));
      expect(result[1]!.actions).not.toContain("partition-resize");
    }
  });
  it("never enables writable mounts or format through device write protection", () => {
    const input = raw();
    const result = parseUtilityDevices(
      { blockdevices: [{ ...input.blockdevices[0], ro: true }] },
      mount("8:1", "/media/external"),
    );
    for (const node of result) node.diskseq = "10";
    utilityActions(result, tools, true, new Set(["ext4"]));
    expect(result[1]!.actions).toContain("unmount");
    expect(result.every((n) => !n.actions.includes("format") && !n.actions.includes("mount"))).toBe(
      true,
    );
  });
  it("refuses external preparation for nested, bind and overmounted paths", () => {
    for (const table of [
      [mount("8:1", "/media/external"), mount("9:1", "/media/external/nested")].join("\n"),
      mount("8:1", "/media/external").replace(" / /media", " /directory /media"),
      [mount("8:1", "/media/external"), mount("8:1", "/media/external")].join("\n"),
    ]) {
      const result = parseUtilityDevices(raw(), table);
      for (const node of result) node.diskseq = "10";
      utilityActions(result, tools, true, new Set(["ext4"]));
      expect(result[0]!.actions).not.toContain("format");
      expect(result[1]!.actions).not.toContain("unmount");
      expect(result[1]!.actions).not.toContain("mount");
    }
  });
  it("matches Btrfs mount sources when mountinfo uses an anonymous major number", () => {
    const result = parseUtilityDevices(
      raw(),
      mount("0:42", "/", "btrfs", "/dev/disk/by-uuid/fixture-uuid"),
    );
    expect(result[1]!.protection).toContain("system");
    const protectedStorage = protectUtilityStorage(raw(), mount("0:42", "/", "btrfs"), ["/"]);
    expect(protectedStorage.known).toBe(true);
    expect([...protectedStorage.kernels]).toEqual(["sda"]);
  });
  it("protects every physical provider of an LVM/RAID root and custom Docker bind source", () => {
    const input = {
      blockdevices: ["sda", "sdb"].map((name, i) => ({
        name,
        type: "disk",
        "maj:min": `8:${i * 16}`,
        children: [{ name: "vg-data", kname: "dm-0", type: "lvm", "maj:min": "253:0" }],
      })),
    };
    const result = protectUtilityStorage(
      input,
      [mount("253:0", "/"), mount("253:0", "/srv/container-data")].join("\n"),
      ["/", "/srv/container-data/bind"],
    );
    expect(result.known).toBe(true);
    expect([...result.kernels].sort()).toEqual(["sda", "sdb"]);
  });
  it("resolves /dev/mapper aliases and the longest bind mount", () => {
    const table = [
      mount("8:1", "/"),
      mount("0:40", "/srv/docker", "btrfs", "/dev/mapper/custom"),
    ].join("\n");
    const input = raw();
    input.blockdevices.push({
      ...input.blockdevices[0]!,
      name: "sdb",
      kname: "sdb",
      "maj:min": "8:16",
      children: [{ ...input.blockdevices[0]!.children[0]!, name: "sdb1", "maj:min": "8:17" }],
    });
    const result = protectUtilityStorage(
      input,
      table,
      ["/", "/srv/docker/volumes"],
      new Map([["/dev/mapper/custom", "/dev/sdb1"]]),
    );
    expect(result.known).toBe(true);
    expect(result.kernels.has("sdb")).toBe(true);
  });
  it.each(["overlay", "zfs", "unknown"])(
    "fails closed when %s storage has no known physical provider",
    (fs) => {
      expect(protectUtilityStorage(raw(), mount("0:42", "/", fs, fs), ["/"]).known).toBe(false);
    },
  );
  it("does not accept a loop-backed root as an independent physical provider", () => {
    expect(
      protectUtilityStorage(
        { blockdevices: [{ name: "loop0", type: "loop", "maj:min": "7:0" }] },
        mount("7:0", "/"),
        ["/"],
      ).known,
    ).toBe(false);
  });
  it("propagates system, stacked-device and busy guards to the entire physical family", () => {
    for (const reason of ["system", "stacked-device", "docker-protection-unknown"]) {
      const result = nodes();
      result[1]!.protection.push(reason);
      utilityActions(result, tools, true, new Set(["ext4"]));
      expect(result.every((n) => n.protected && n.actions.length === 0)).toBe(true);
    }
    const result = nodes();
    result[1]!.busy = true;
    utilityActions(result, tools, true, new Set(["ext4"]));
    expect(result.every((n) => n.busy && n.actions.length === 0)).toBe(true);
  });
  it("hides all mutations on mounted families and unmanaged external unmounts", () => {
    const result = nodes();
    result[1]!.mountpoints = ["/media/external"];
    utilityActions(result, tools, true, new Set(["ext4"]));
    expect(result[0]!.actions).toEqual(["benchmark"]);
    expect(result[1]!.actions).toEqual(["benchmark"]);
  });
  it("hides writes when device isolation is unavailable, even if userspace tools exist", () => {
    const result = nodes();
    utilityActions(result, tools, true, new Set(["ext4"]), false);
    expect(result[1]!.actions).toContain("check");
    expect(result[1]!.actions).not.toContain("format");
    expect(result[0]!.actions).not.toContain("table");
  });
  it("offers only installed and size-compatible formats", () => {
    const result = nodes();
    result[0]!.sizeBytes = 64 * MIB;
    utilityActions(
      result,
      new Map([...tools].filter(([name]) => name !== "mkfs.ntfs")),
      true,
      new Set(),
    );
    expect(result[0]!.formats).toEqual(["ext4", "exfat", "vfat"]);
  });
  it("hides unsafe repairs and unsupported resize engines", () => {
    for (const fs of ["btrfs", "ntfs", "xfs", "exfat", "vfat"]) {
      const result = nodes();
      result[1]!.fsType = fs;
      utilityActions(result, tools, true, new Set());
      expect(result[1]!.actions.includes("partition-resize")).toBe(fs === "ntfs");
      if (fs === "btrfs" || fs === "ntfs") expect(result[1]!.actions).not.toContain("repair");
    }
    const result = nodes();
    result[1]!.fsType = "ntfs";
    result[1]!.limitations.push("ntfs-check-required");
    utilityActions(result, tools, true, new Set());
    expect(result[1]!.actions).not.toContain("partition-resize");
  });
  it("never mounts duplicate UUIDs and only ejects its own managed mounts", () => {
    const result = nodes();
    result[1]!.uuidAmbiguous = true;
    result[1]!.managed = true;
    utilityActions(result, tools, true, new Set(["ext4"]));
    expect(result[1]!.actions).not.toContain("mount");
    expect(result[1]!.actions).not.toContain("unmount");
    const external = nodes();
    external[1]!.mountpoints = ["/media/external"];
    utilityActions(external, tools, true, new Set());
    expect(external[0]!.actions).not.toContain("eject");
  });
  it("returns bounded schema-validated views without privileged identity internals", () => {
    const views = nodes().map(utilityView);
    DiskUtilitySnapshotSchema.parse({
      source: "host",
      available: true,
      reason: null,
      architecture: "arm64",
      devices: views,
      images: [],
      dependencies: [],
      jobs: [],
    });
    expect(views[0]).not.toHaveProperty("inode");
    expect(views[0]).not.toHaveProperty("deviceNumber");
    expect(
      DiskUtilityRequestSchema.safeParse({
        action: "format",
        targetId: views[0]!.id,
        command: "sh",
      }).success,
    ).toBe(false);
    expect(
      DiskUtilityRequestSchema.safeParse({
        action: "format",
        targetId: views[0]!.id,
        label: "bad\nlabel",
      }).success,
    ).toBe(false);
  });
  it("exposes only explicit user operations with permissions, validation and bounded timeouts", () => {
    for (const [name, operation] of Object.entries(DISK_UTILITY_OPERATIONS)) {
      expect(operation.allowSystemActor).toBe(false);
      expect(operation.timeoutMs).toBeLessThanOrEqual(30_000);
      expect(operation.permission).toBe(
        name.endsWith(".inspect") ? "system:read" : "system:manage",
      );
      expect(operation.params.safeParse({ shell: "sh" }).success).toBe(false);
    }
  });
});

describe("NVMe sanitize status", () => {
  it.each([
    {},
    null,
    { sstat: "1", sprog: 0 },
    { sstat: 1 },
    { sstat: 5, sprog: 0 },
    { sstat: 2, sprog: 65536 },
  ])("retains quarantine on unknown output %j", (value) => {
    expect(parseSanitizeStatus(value)).toBeNull();
  });
  it.each([
    [0, "idle"],
    [1, "succeeded"],
    [2, "running"],
    [3, "failed"],
    [4, "succeeded"],
    [257, "succeeded"],
  ])("decodes the status bits %i", (sstat, state) => {
    expect(parseSanitizeStatus({ sstat, sprog: 32768 })).toEqual({ state, percent: 50 });
  });
});
