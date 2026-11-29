// Public SDK disk utility views; structurally checked against the agent contracts.
export const UTILITY_FILESYSTEMS = ["ext4", "exfat", "vfat", "ntfs", "xfs", "btrfs"] as const;
export type UtilityFilesystem = (typeof UTILITY_FILESYSTEMS)[number];
export const DISK_UTILITY_ACTIONS = [
  "format",
  "partition-create",
  "partition-delete",
  "partition-resize",
  "table",
  "mount",
  "unmount",
  "check",
  "repair",
  "benchmark",
  "clone",
  "image-create",
  "image-restore",
  "erase",
  "label",
  "eject",
  "install",
] as const;
export type DiskUtilityAction = (typeof DISK_UTILITY_ACTIONS)[number];

export interface UtilityHealth {
  available: boolean;
  healthy: boolean | null;
  temperatureC: number | null;
  powerOnHours: number | null;
  percentageUsed: number | null;
  mediaErrors: number | null;
  messages: string[];
}
export interface UtilityDevice {
  id: string;
  parentId: string | null;
  path: string;
  name: string;
  kind: "disk" | "part";
  model: string | null;
  serial: string | null;
  transport: string | null;
  sizeBytes: number;
  startBytes: number;
  sectorBytes: number;
  partitionNumber: number | null;
  table: "gpt" | "dos" | null;
  fsType: string | null;
  uuid: string | null;
  label: string | null;
  mountpoints: string[];
  managed: boolean;
  persistent: boolean;
  writeProtected: boolean;
  readOnly: boolean;
  protected: boolean;
  protection: string[];
  limitations: string[];
  busy: boolean;
  actions: DiskUtilityAction[];
  formats: UtilityFilesystem[];
  health: UtilityHealth | null;
}
export interface UtilityImage {
  id: string;
  name: string;
  sizeBytes: number;
  sha256: string;
  kind: "disk" | "part";
  table: "gpt" | "dos" | null;
  createdAt: number;
}
export interface UtilityDependency {
  id: string;
  package: string;
  available: boolean;
  installable: boolean;
}
export interface DiskUtilityJob {
  id: string;
  action: DiskUtilityAction;
  target: string;
  targetId: string;
  state: "running" | "succeeded" | "warning" | "failed" | "cancelled" | "interrupted";
  stage: string;
  bytesDone: number;
  bytesTotal: number | null;
  percent: number | null;
  startedAt: number;
  finishedAt: number | null;
  cancellable: boolean;
  partial: boolean;
  error: string | null;
  output: string[];
  result: Record<string, number | string | boolean | null>;
}
export interface DiskUtilitySnapshot {
  source: "host";
  available: boolean;
  reason: string | null;
  architecture: string;
  devices: UtilityDevice[];
  images: UtilityImage[];
  dependencies: UtilityDependency[];
  jobs: DiskUtilityJob[];
}
export type DiskUtilityRequest = {
  action: DiskUtilityAction;
  targetId: string;
  filesystem?: UtilityFilesystem | undefined;
  label?: string | undefined;
  startBytes?: number | undefined;
  sizeBytes?: number | undefined;
  table?: "gpt" | "dos" | undefined;
  persistent?: boolean | undefined;
  sourceId?: string | undefined;
  imageId?: string | undefined;
  imageName?: string | undefined;
  dependency?: string | undefined;
};
export interface DiskUtilityPlan {
  id: string;
  action: DiskUtilityAction;
  target: UtilityDevice | null;
  source: UtilityDevice | null;
  image: UtilityImage | null;
  request: DiskUtilityRequest;
  confirmation: string;
  destructive: boolean;
  expiresAt: number;
  warnings: string[];
}

export const UTILITY_DEPENDENCIES = {
  isolation: { package: "dmsetup", tools: ["dmsetup"] },
  partitiontables: { package: "fdisk", tools: ["sfdisk"] },
  udev: { package: "udev", tools: ["udevadm", "systemd-run"] },
  partitioning: { package: "parted", tools: ["parted", "partprobe"] },
  ext4: {
    package: "e2fsprogs",
    tools: ["mkfs.ext4", "e2fsck", "resize2fs", "dumpe2fs", "e2label"],
  },
  exfat: { package: "exfatprogs", tools: ["mkfs.exfat", "fsck.exfat", "tune.exfat"] },
  vfat: { package: "dosfstools", tools: ["mkfs.fat", "fsck.fat", "fatlabel"] },
  ntfs: { package: "ntfs-3g", tools: ["mkfs.ntfs", "ntfsfix", "ntfsresize", "ntfslabel"] },
  xfs: { package: "xfsprogs", tools: ["mkfs.xfs", "xfs_repair", "xfs_admin"] },
  btrfs: { package: "btrfs-progs", tools: ["mkfs.btrfs", "btrfs"] },
  smart: { package: "smartmontools", tools: ["smartctl"] },
  nvme: { package: "nvme-cli", tools: ["nvme"] },
  gpt: { package: "gdisk", tools: ["sgdisk"] },
  block: { package: "util-linux", tools: ["lsblk", "wipefs", "blockdev", "blkid"] },
} as const;
export type UtilityDependencyId = keyof typeof UTILITY_DEPENDENCIES;
