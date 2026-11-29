import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename } from "node:path";
import { findExecutable, runCommand, isSystemMount, type DiskManager } from "@everyos/system";
import { UTILITY_DEPENDENCIES } from "@everyos/shared";
export { UTILITY_DEPENDENCIES } from "@everyos/shared";
import type {
  UtilityDevice,
  UtilityFilesystem,
  UtilityHealth,
  UtilityDependency,
} from "@everyos/shared";
import {
  parseDiskMounts,
  resolveDiskMountSources,
} from "../../../packages/system/src/disks/mounts.ts";
import { verifiedDiskLoops } from "../../../packages/system/src/disks/fixtures.ts";
import { utilityMounts, type UtilityMount } from "./disk-utility-mounts.ts";

export type UtilityDependencyId = keyof typeof UTILITY_DEPENDENCIES;
export type UtilityTools = Map<string, string>;
export interface InternalDevice extends UtilityDevice {
  kernel: string;
  deviceNumber: string;
  rootKernel: string;
  diskseq: string | null;
  inode: number;
  rdev: number;
  identity: string;
  secureErase: boolean;
  uuidAmbiguous: boolean;
  mounts: UtilityMount[];
}
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 256) : null);
const number = (v: unknown) =>
  typeof v === "number" || typeof v === "string" ? Math.max(0, Number(v) || 0) : 0;
const flag = (v: unknown) => v === true || v === 1 || v === "1";
export const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const utilityView = (node: InternalDevice): UtilityDevice => {
  const {
    kernel: _kernel,
    deviceNumber: _number,
    rootKernel: _root,
    diskseq: _seq,
    inode: _inode,
    rdev: _rdev,
    identity: _identity,
    secureErase: _erase,
    uuidAmbiguous: _ambiguous,
    mounts: _mounts,
    ...view
  } = node;
  return view;
};

export async function utilityTools(): Promise<UtilityTools> {
  const names = [
    ...new Set([
      ...Object.values(UTILITY_DEPENDENCIES).flatMap((d) => [...d.tools]),
      "apt-get",
      "apt-cache",
      "dpkg-query",
      "systemctl",
      "systemd-run",
      "python3",
      "umount",
    ]),
  ];
  const paths = await Promise.all(names.map((name) => findExecutable(name, { refresh: true })));
  return new Map(names.flatMap((name, i) => (paths[i] ? [[name, paths[i]] as const] : [])));
}
export function utilityDependencies(
  tools: UtilityTools,
  installable: boolean,
): UtilityDependency[] {
  return Object.entries(UTILITY_DEPENDENCIES).map(([id, dependency]) => ({
    id,
    package: dependency.package,
    available: dependency.tools.every((tool) => tools.has(tool)),
    installable: installable && (id !== "udev" || tools.has("systemd-run")),
  }));
}
const FORMS: Record<UtilityFilesystem, string> = {
  ext4: "mkfs.ext4",
  exfat: "mkfs.exfat",
  vfat: "mkfs.fat",
  ntfs: "mkfs.ntfs",
  xfs: "mkfs.xfs",
  btrfs: "mkfs.btrfs",
};
const CHECKS: Record<UtilityFilesystem, string> = {
  ext4: "e2fsck",
  exfat: "fsck.exfat",
  vfat: "fsck.fat",
  ntfs: "ntfsfix",
  xfs: "xfs_repair",
  btrfs: "btrfs",
};
const LABELS: Record<UtilityFilesystem, string> = {
  ext4: "e2label",
  exfat: "tune.exfat",
  vfat: "fatlabel",
  ntfs: "ntfslabel",
  xfs: "xfs_admin",
  btrfs: "btrfs",
};
const MIB = 1024 ** 2;

/** Physical providers include every branch below an LVM/crypt/RAID volume, not only its leaf. */
export function protectUtilityStorage(
  json: unknown,
  table: string,
  paths: string[],
  sources: ReadonlyMap<string, string> = new Map(),
) {
  const raw = (json as { blockdevices?: unknown })?.blockdevices;
  const providers = new Map<string, Set<string>>();
  const physical = new Set<string>();
  const add = (key: string, kernel: string) => {
    const values = providers.get(key) ?? new Set<string>();
    values.add(kernel);
    providers.set(key, values);
  };
  const visit = (entry: Record<string, unknown>, kernel: string) => {
    for (const key of [
      text(entry["maj:min"]),
      `/dev/${basename(text(entry.kname) ?? text(entry.name) ?? "")}`,
      `/dev/mapper/${text(entry.name)}`,
      `/dev/disk/by-uuid/${text(entry.uuid)}`,
    ])
      if (key) add(key, kernel);
    if (Array.isArray(entry.children))
      for (const child of entry.children) visit(child as Record<string, unknown>, kernel);
  };
  if (Array.isArray(raw))
    for (const entry of raw as Array<Record<string, unknown>>) {
      if (entry.type === "disk")
        physical.add(basename(text(entry.kname) ?? text(entry.name) ?? ""));
      if (entry.type === "disk" || entry.type === "loop")
        visit(entry, basename(text(entry.kname) ?? text(entry.name) ?? ""));
    }
  const mounts = parseDiskMounts(table);
  const kernels = new Set<string>();
  let known = true;
  for (const path of paths) {
    const mount = mounts
      .filter(
        (m) =>
          path === m.mountpoint || path.startsWith(m.mountpoint === "/" ? "/" : m.mountpoint + "/"),
      )
      .sort((a, b) => b.mountpoint.length - a.mountpoint.length)[0];
    if (!mount) {
      known = false;
      continue;
    }
    const backing = new Set([
      ...(providers.get(mount.deviceNumber) ?? []),
      ...(providers.get(sources.get(mount.device) ?? mount.device) ?? []),
    ]);
    if (
      !backing.size &&
      (path === "/" ||
        !["tmpfs", "devtmpfs", "ramfs", "nfs", "nfs4", "cifs", "fuse.sshfs"].includes(mount.fsType))
    )
      known = false;
    if (path === "/" && ![...backing].some((kernel) => physical.has(kernel))) known = false;
    for (const kernel of backing) kernels.add(kernel);
  }
  return { kernels, known };
}

/** Pure parser also used by fixture tests; production enriches identities from sysfs and /dev. */
export function parseUtilityDevices(
  json: unknown,
  mountinfo: string,
  allowedLoops: ReadonlySet<string> = new Set(),
  resolvedSources: ReadonlyMap<string, string> = new Map(),
): InternalDevice[] {
  const devices = (json as { blockdevices?: unknown })?.blockdevices;
  if (!Array.isArray(devices)) return [];
  const mounts = parseDiskMounts(mountinfo);
  const mountRecords = utilityMounts(mountinfo);
  const result: InternalDevice[] = [];
  const visit = (raw: Record<string, unknown>, parent: InternalDevice | null) => {
    const kernel = basename(text(raw.kname) ?? text(raw.name) ?? "");
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(kernel)) return;
    if (
      !parent &&
      !allowedLoops.has(kernel) &&
      (raw.type !== "disk" || /^(loop|ram|zram|sr|fd)/.test(kernel))
    )
      return;
    if (parent && raw.type !== "part") {
      parent.protection.push("stacked-device");
      return;
    }
    const points = mounts.filter(
      (m) =>
        m.deviceNumber === raw["maj:min"] ||
        [`/dev/${kernel}`, `/dev/disk/by-uuid/${text(raw.uuid)}`].includes(
          resolvedSources.get(m.device) ?? m.device,
        ),
    );
    const writeProtected = flag(raw.ro) || (parent?.writeProtected ?? false);
    const path = `/dev/${kernel}`;
    const identity = fingerprint([path, raw["maj:min"], raw.size, raw.serial, raw.wwn]);
    const node: InternalDevice = {
      id: identity.slice(0, 32),
      parentId: parent?.id ?? null,
      path,
      name: kernel,
      kind: parent ? "part" : "disk",
      model: text(raw.model) ?? parent?.model ?? null,
      serial: text(raw.serial) ?? parent?.serial ?? null,
      transport: text(raw.tran) ?? parent?.transport ?? null,
      sizeBytes: number(raw.size),
      startBytes: number(raw.start) * 512,
      sectorBytes: number(raw["log-sec"]) || parent?.sectorBytes || 512,
      partitionNumber: parent
        ? number(raw.partn) || Number(/(\d+)$/.exec(kernel)?.[1]) || null
        : null,
      table: raw.pttype === "gpt" || raw.pttype === "dos" ? raw.pttype : (parent?.table ?? null),
      fsType: text(raw.fstype),
      uuid: text(raw.uuid),
      label: text(raw.label),
      mountpoints: points.map((m) => m.mountpoint),
      mounts: mountRecords.filter((m) => points.some((p) => p.mountpoint === m.path)),
      managed: false,
      persistent: false,
      writeProtected,
      readOnly: writeProtected || points.some((m) => m.readOnly),
      protected: false,
      protection: [],
      limitations: [],
      busy: false,
      actions: [],
      formats: [],
      health: null,
      kernel,
      deviceNumber: text(raw["maj:min"]) ?? "",
      rootKernel: parent?.rootKernel ?? kernel,
      diskseq: null,
      inode: 0,
      rdev: 0,
      identity,
      secureErase: false,
      uuidAmbiguous: false,
    };
    if (
      points.some((m) => isSystemMount(m.mountpoint)) ||
      (Array.isArray(raw.mountpoints) &&
        raw.mountpoints.some((p) => typeof p === "string" && isSystemMount(p)))
    )
      node.protection.push("system");
    if (Array.isArray(raw.mountpoints) && raw.mountpoints.includes("[SWAP]"))
      node.protection.push("swap");
    result.push(node);
    if (Array.isArray(raw.children))
      for (const child of raw.children) visit(child as Record<string, unknown>, node);
  };
  for (const raw of devices.slice(0, 128)) visit(raw as Record<string, unknown>, null);
  return result.slice(0, 512);
}

export function utilityActions(
  nodes: InternalDevice[],
  tools: UtilityTools,
  enabled: boolean,
  drivers: ReadonlySet<string>,
  isolationAvailable = tools.has("dmsetup"),
  mountAvailable = tools.has("systemctl"),
): void {
  for (const node of nodes) {
    const family = nodes.filter((n) => n.rootKernel === node.rootKernel);
    node.protection = [...new Set(family.flatMap((n) => n.protection))];
    node.protected = node.protection.length > 0;
    node.busy = family.some((n) => n.busy);
    if (!enabled || !node.diskseq || node.protected || node.busy || node.sizeBytes === 0) continue;
    const children = nodes.filter((n) => n.parentId === node.id);
    const offline = family.every((n) => n.mountpoints.length === 0);
    const writable = family.every((n) => !n.writeProtected && !n.readOnly);
    const hardwareWritable = family.every((n) => !n.writeProtected);
    const detachAvailable =
      mountAvailable && ["python3", "umount", "systemd-run"].every((tool) => tools.has(tool));
    const detachable = family.every(
      (n) =>
        !n.mountpoints.length ||
        (n.managed && n.uuid && !n.uuidAmbiguous) ||
        (detachAvailable &&
          n.mounts.length === n.mountpoints.length &&
          n.mounts.every((m) => m.safe)),
    );
    if (!hardwareWritable && !node.readOnly) node.limitations.push("family-read-only");
    const fs = node.fsType as UtilityFilesystem;
    node.actions.push("benchmark");
    if (offline) node.actions.push("image-create");
    if (hardwareWritable && isolationAvailable && (offline || detachable)) {
      if (
        tools.has("wipefs") &&
        (node.kind === "disk" ||
          (node.table !== null && tools.has("sfdisk") && tools.has("partprobe")))
      ) {
        node.formats = (Object.keys(FORMS) as UtilityFilesystem[]).filter(
          (f) =>
            tools.has(FORMS[f]) &&
            node.sizeBytes >=
              { ext4: 16, exfat: 1, vfat: 33, ntfs: 16, xfs: 300, btrfs: 128 }[f] * MIB,
        );
        if (node.formats.length) node.actions.push("format");
      }
    }
    if (writable && isolationAvailable) {
      if (offline && tools.has("wipefs")) node.actions.push("clone", "image-restore");
      if (offline && node.kind === "disk" && tools.has("sfdisk") && tools.has("partprobe")) {
        node.actions.push("table");
        if (
          (node.table === "gpt" && children.length < 128) ||
          (node.table === "dos" && children.length < 4)
        )
          node.actions.push("partition-create");
      }
      if (
        offline &&
        node.kind === "part" &&
        node.partitionNumber &&
        node.table !== null &&
        tools.has("sfdisk") &&
        tools.has("partprobe")
      ) {
        node.actions.push("partition-delete");
        if (
          tools.has("sfdisk") &&
          ((fs === "ext4" && ["resize2fs", "e2fsck", "dumpe2fs"].every((t) => tools.has(t))) ||
            (fs === "ntfs" &&
              tools.has("ntfsresize") &&
              !node.limitations.includes("ntfs-check-required")))
        )
          node.actions.push("partition-resize");
      }
      if (offline && CHECKS[fs] && tools.has(CHECKS[fs]) && fs !== "btrfs" && fs !== "ntfs")
        node.actions.push("repair");
      if (offline && LABELS[fs] && tools.has(LABELS[fs])) node.actions.push("label");
      if (
        mountAvailable &&
        !node.mountpoints.length &&
        !children.length &&
        node.uuid &&
        !node.uuidAmbiguous &&
        drivers.has(fs === "ntfs" ? "ntfs3" : fs)
      )
        node.actions.push("mount");
      if (offline && node.kind === "disk" && node.secureErase && tools.has("nvme"))
        node.actions.push("erase");
    } else if (
      mountAvailable &&
      !node.mountpoints.length &&
      !children.length &&
      node.uuid &&
      !node.uuidAmbiguous &&
      drivers.has(fs === "ntfs" ? "ntfs3" : fs)
    )
      node.actions.push("mount");
    if (offline && CHECKS[fs] && tools.has(CHECKS[fs])) node.actions.push("check");
    if (mountAvailable && node.managed && node.uuid && !node.uuidAmbiguous) {
      node.actions.push("unmount");
      if (drivers.has(fs === "ntfs" ? "ntfs3" : fs)) node.actions.push("mount");
    }
    if (
      detachAvailable &&
      node.mountpoints.length &&
      node.mounts.every((m) => m.safe) &&
      node.mounts.length === node.mountpoints.length
    ) {
      if (!node.actions.includes("unmount")) node.actions.push("unmount");
      if (
        hardwareWritable &&
        detachable &&
        node.uuid &&
        !node.uuidAmbiguous &&
        !children.length &&
        drivers.has(fs === "ntfs" ? "ntfs3" : fs) &&
        !node.actions.includes("mount")
      )
        node.actions.push("mount");
    }
    if (
      mountAvailable &&
      node.kind === "disk" &&
      family.some((n) => n.managed) &&
      family.every((n) => !n.mountpoints.length || n.managed)
    )
      node.actions.push("eject");
  }
}

export async function collectUtilityDevices(options: {
  disks: DiskManager;
  tools: UtilityTools;
  enabled: boolean;
  protectedPaths: string[];
  protectionKnown: boolean;
  isolationAvailable?: boolean;
  fixture?: { root: string; devices: string[] };
}): Promise<InternalDevice[]> {
  const binary = options.tools.get("lsblk");
  if (!binary) return [];
  const [output, table, managed] = await Promise.all([
    runCommand(
      binary,
      [
        "--json",
        "--bytes",
        "--output",
        "NAME,KNAME,TYPE,SIZE,START,LOG-SEC,RO,MODEL,SERIAL,WWN,TRAN,FSTYPE,UUID,LABEL,PTTYPE,MAJ:MIN,MOUNTPOINTS",
      ],
      { timeoutMs: 10_000 },
    ),
    readFile("/proc/1/mountinfo", "utf8"),
    options.disks.list(),
  ]);
  const allowedLoops = await verifiedDiskLoops(options.fixture);
  const sources = await resolveDiskMountSources(table);
  const nodes = parseUtilityDevices(JSON.parse(output) as unknown, table, allowedLoops, sources);
  const resolvedSources = sources;
  const swaps = await readFile("/proc/swaps", "utf8");
  const swapPaths = swaps
    .split("\n")
    .slice(1)
    .filter(Boolean)
    .map((line) => line.split(/\s+/)[0]!)
    .filter((path) => !path.startsWith("/dev/"));
  const protectedPaths = await Promise.all(
    [...options.protectedPaths, ...swapPaths].map((path) => realpath(path).catch(() => path)),
  );
  const storage = protectUtilityStorage(
    JSON.parse(output) as unknown,
    table,
    protectedPaths,
    resolvedSources,
  );
  for (const node of nodes) {
    const oldId = node.id;
    try {
      const [info, diskseq, holders] = await Promise.all([
        lstat(node.path),
        readFile(`/sys/class/block/${node.rootKernel}/diskseq`, "utf8"),
        readdir(`/sys/class/block/${node.kernel}/holders`),
      ]);
      if (!info.isBlockDevice() || info.isSymbolicLink()) throw new Error("device-type");
      node.inode = info.ino;
      node.rdev = info.rdev;
      node.diskseq = diskseq.trim();
      node.identity = fingerprint([
        node.rootKernel,
        node.diskseq,
        info.ino,
        info.rdev,
        node.serial,
      ]);
      node.id = fingerprint([node.identity, node.path]).slice(0, 32);
      for (const child of nodes.filter((n) => n.parentId === oldId)) child.parentId = node.id;
      node.busy = holders.length > 0;
    } catch {
      node.protection.push("identity-unavailable");
    }
    if (!options.protectionKnown) node.protection.push("docker-protection-unknown");
    if (!storage.known) node.protection.push("storage-protection-unknown");
    if (storage.kernels.has(node.rootKernel)) node.protection.push("system-or-docker-storage");
    if (
      swaps
        .split("\n")
        .some((line) => line.startsWith(node.path + " ") || line.startsWith(node.path + "\t"))
    )
      node.protection.push("swap");
    const volume = managed.disks
      .flatMap((disk) => disk.volumes)
      .find((v) => v.name === node.kernel);
    node.managed = volume?.managed ?? false;
    node.persistent = volume?.persistent ?? false;
    const blkid = options.tools.get("blkid");
    if (blkid && node.inode) {
      try {
        const probe = await runCommand(blkid, ["--probe", "--output", "export", node.path], {
          timeoutMs: 2_000,
          maxBytes: 16_384,
          okExitCodes: [0, 2],
        });
        const fields = new Map(
          probe.split("\n").flatMap((line) => {
            const separator = line.indexOf("=");
            return separator < 0 ? [] : [[line.slice(0, separator), line.slice(separator + 1)]];
          }),
        );
        node.fsType = fields.get("TYPE") ?? null;
        node.uuid = fields.get("UUID") ?? null;
        node.label = fields.get("LABEL") ?? null;
        if (node.kind === "disk")
          node.table =
            fields.get("PTTYPE") === "gpt" ? "gpt" : fields.get("PTTYPE") === "dos" ? "dos" : null;
      } catch {
        node.protection.push("filesystem-probe-unavailable");
      }
    }
    if (node.fsType === "ntfs" && options.tools.has("ntfsresize")) {
      try {
        await runCommand(options.tools.get("ntfsresize")!, ["--info", "--no-action", node.path], {
          timeoutMs: 5_000,
          maxBytes: 16_384,
        });
      } catch {
        node.limitations.push("ntfs-check-required");
      }
    }
    if (node.kind === "disk" && /^nvme\d+n\d+$/.test(node.kernel) && options.tools.has("nvme")) {
      const controller = node.kernel.replace(/n\d+$/, "");
      try {
        const [identity, namespaces, sanitize] = await Promise.all([
          runCommand(options.tools.get("nvme")!, ["id-ctrl", node.path, "--output-format=json"], {
            timeoutMs: 5_000,
          }),
          runCommand(
            options.tools.get("nvme")!,
            ["list-ns", node.path, "--all", "--output-format=json"],
            { timeoutMs: 5_000 },
          ),
          runCommand(
            options.tools.get("nvme")!,
            ["sanitize-log", node.path, "--output-format=json"],
            {
              timeoutMs: 5_000,
            },
          ),
        ]);
        const ns = JSON.parse(namespaces) as { nsid_list?: unknown[] };
        const sanitizeStatus = parseSanitizeStatus(JSON.parse(sanitize));
        if (sanitizeStatus?.state === "running") node.protection.push("sanitize-in-progress");
        node.secureErase =
          (number((JSON.parse(identity) as { sanicap?: unknown }).sanicap) & 2) !== 0 &&
          ns.nsid_list?.length === 1 &&
          sanitizeStatus !== null &&
          sanitizeStatus?.state !== "running" &&
          nodes.filter((n) => n.kind === "disk" && n.kernel.startsWith(controller + "n")).length ===
            1;
      } catch {
        /* Secure erase remains unavailable unless the controller positively advertises it. */
      }
    }
  }
  for (const node of nodes) {
    node.uuidAmbiguous = Boolean(
      node.uuid &&
      nodes.some((other) => other.uuid === node.uuid && other.rootKernel !== node.rootKernel),
    );
    if (node.uuidAmbiguous && node.fsType === "btrfs")
      node.protection.push("multi-device-filesystem");
    if (node.uuidAmbiguous) node.limitations.push("ambiguous-uuid");
  }
  const drivers = new Set((await readFile("/proc/filesystems", "utf8")).split(/\s+/));
  const modinfo = await findExecutable("modinfo");
  if (modinfo)
    for (const fs of ["ext4", "exfat", "vfat", "ntfs3", "xfs", "btrfs"]) {
      if (!drivers.has(fs))
        await runCommand(modinfo, ["-n", fs], { timeoutMs: 1_000 }).then(
          () => drivers.add(fs),
          () => undefined,
        );
    }
  utilityActions(
    nodes,
    options.tools,
    options.enabled,
    drivers,
    options.isolationAvailable ?? false,
    options.tools.has("systemctl") &&
      (await lstat("/run/systemd/system").catch(() => null))?.isDirectory() === true,
  );
  return nodes;
}

/** Unknown controller output must never release the write quarantine. */
export function parseSanitizeStatus(value: unknown): {
  state: "idle" | "running" | "succeeded" | "failed";
  percent: number;
} | null {
  const log = value as { sstat?: unknown; sprog?: unknown } | null;
  if (
    !Number.isInteger(log?.sstat) ||
    !Number.isInteger(log?.sprog) ||
    (log!.sstat as number) < 0 ||
    (log!.sprog as number) < 0 ||
    (log!.sprog as number) > 65535
  )
    return null;
  const status = (log!.sstat as number) & 7;
  const state =
    status === 0
      ? "idle"
      : status === 1 || status === 4
        ? "succeeded"
        : status === 2
          ? "running"
          : status === 3
            ? "failed"
            : null;
  return state ? { state, percent: Math.min(99.9, ((log!.sprog as number) / 65536) * 100) } : null;
}

/** smartctl's health bits are data, not transport failure. Never enable SMART or change a drive. */
export async function utilityHealth(
  node: InternalDevice,
  tools: UtilityTools,
): Promise<UtilityHealth> {
  const empty: UtilityHealth = {
    available: false,
    healthy: null,
    temperatureC: null,
    powerOnHours: null,
    percentageUsed: null,
    mediaErrors: null,
    messages: [],
  };
  const binary = tools.get("smartctl");
  if (!binary || node.kind !== "disk") return empty;
  try {
    const output = await runCommand(binary, ["--all", "--json", "--nocheck=standby", node.path], {
      timeoutMs: 10_000,
      maxBytes: 512 * 1024,
      okExitCodes: Array.from({ length: 256 }, (_, i) => i).filter((code) => (code & 3) === 0),
    });
    const value = JSON.parse(output) as {
      smart_status?: { passed?: boolean };
      temperature?: { current?: number };
      power_on_time?: { hours?: number };
      nvme_smart_health_information_log?: {
        percentage_used?: number;
        media_errors?: number;
        power_on_hours?: number;
      };
      smartctl?: { messages?: Array<{ string?: string }> };
    };
    return {
      available: typeof value.smart_status?.passed === "boolean",
      healthy: value.smart_status?.passed ?? null,
      temperatureC: value.temperature?.current ?? null,
      powerOnHours:
        value.power_on_time?.hours ??
        value.nvme_smart_health_information_log?.power_on_hours ??
        null,
      percentageUsed: value.nvme_smart_health_information_log?.percentage_used ?? null,
      mediaErrors: value.nvme_smart_health_information_log?.media_errors ?? null,
      messages: (value.smartctl?.messages ?? [])
        .flatMap((m) => (m.string ? [m.string.slice(0, 256)] : []))
        .slice(0, 20),
    };
  } catch {
    return empty;
  }
}

/** A pinned descriptor must still name the same kernel disk instance, including after hotplug. */
export async function verifyUtilityIdentity(node: InternalDevice): Promise<void> {
  const [info, sequence] = await Promise.all([
    lstat(node.path),
    readFile(`/sys/class/block/${node.rootKernel}/diskseq`, "utf8"),
  ]);
  if (
    !info.isBlockDevice() ||
    info.ino !== node.inode ||
    info.rdev !== node.rdev ||
    sequence.trim() !== node.diskseq
  )
    throw new Error("DISK_TARGET_CHANGED");
}
