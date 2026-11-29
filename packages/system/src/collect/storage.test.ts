import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiskList } from "@everyos/shared";
import { StorageUsageSchema } from "@everyos/shared/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as FsPromises from "node:fs/promises";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof FsPromises>()),
  statfs: vi.fn(),
}));
import { statfs } from "node:fs/promises";
import { collectStorage } from "./storage.ts";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "everyos-storage-"));
  roots.push(root);
  mkdirSync(join(root, "proc/1"), { recursive: true });
  // Agent sandbox mounts differ from the real host mounts.
  writeFileSync(join(root, "proc/mounts"), "/dev/sda1 /sandbox ext4 rw 0 0\n");
  const mountpoint = `/media/${root.split("/").at(-1)}`;
  writeFileSync(join(root, "proc/1/mounts"), `/dev/sda1 ${mountpoint} ext4 ro 0 0\n`);
  const metadata: DiskList = {
    source: "host",
    mountRoot: "/srv/everyos/disks",
    remembered: [],
    disks: [
      {
        name: "sda",
        model: "USB",
        sizeBytes: 32000,
        transport: "usb",
        removable: true,
        system: false,
        volumes: [
          {
            name: "sda1",
            uuid: "ABCD-1234",
            sizeBytes: 31000,
            fsType: "ext4",
            label: "Protected",
            mountpoints: [mountpoint],
            managed: false,
            persistent: false,
            supported: true,
            readOnly: true,
            writeProtected: true,
          },
        ],
      },
    ],
  };
  const options = {
    paths: { root, platform: "linux" as const },
    disks: () => Promise.resolve(metadata),
  };
  return { root, mountpoint, options };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("storage metadata", () => {
  it.each(["EACCES", "EPERM"])(
    "keeps capacity and protection when statfs reports %s",
    async (code) => {
      const { mountpoint, options } = fixture();
      vi.mocked(statfs).mockRejectedValueOnce(Object.assign(new Error("denied"), { code }));
      const result = await collectStorage(options);
      expect(StorageUsageSchema.parse(result)).toEqual(result);
      expect(result.mounts).toEqual([
        expect.objectContaining({
          mountpoint,
          totalBytes: 31000,
          readOnly: true,
          writeProtected: true,
          accessError: "permission-denied",
          usedBytes: null,
          availableBytes: null,
          inodesTotal: null,
          inodesFree: null,
        }),
      ]);
    },
  );

  it("keeps inaccessible mounts with unknown capacity if block metadata is unavailable", async () => {
    const { options } = fixture();
    vi.mocked(statfs).mockRejectedValueOnce(new Error("offline"));
    const result = await collectStorage({
      ...options,
      disks: () => Promise.reject(new Error("offline")),
    });
    expect(result.mounts).toEqual([
      expect.objectContaining({
        totalBytes: null,
        usedBytes: null,
        accessError: "unavailable",
      }),
    ]);
  });

  it("retains metadata during timeout backoff and resumes measuring after recovery", async () => {
    const { options } = fixture();
    vi.useFakeTimers();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.mocked(statfs).mockImplementationOnce(() => {
      started();
      return new Promise(() => {});
    });
    const first = collectStorage({ ...options, now: () => 1 });
    await ready;
    await vi.advanceTimersByTimeAsync(2100);
    expect((await first).mounts[0]).toMatchObject({
      totalBytes: 31000,
      accessError: "unavailable",
    });
    expect((await collectStorage({ ...options, now: () => 2000 })).mounts[0]).toMatchObject({
      totalBytes: 31000,
      usedBytes: null,
    });
    expect(statfs).toHaveBeenCalledTimes(1);
    vi.mocked(statfs).mockResolvedValueOnce({
      type: 0,
      bsize: 100,
      frsize: 100,
      blocks: 300,
      bfree: 100,
      bavail: 90,
      files: 1000,
      ffree: 900,
    });
    expect((await collectStorage({ ...options, now: () => 300002 })).mounts[0]).toMatchObject({
      totalBytes: 30000,
      usedBytes: 20000,
      availableBytes: 9000,
      accessError: null,
    });
  });
});
