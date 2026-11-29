import { withUtilityAlias, cleanupUtilityAlias } from "./disk-utility-alias.ts";
import { unmountUtilityVolume, unmountWorkerInactive } from "./disk-utility-mounts.ts";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  statfs,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "@everyos/logger";
import { OperationError, type Actor } from "@everyos/agent-protocol";
import { DiskError, type DiskManager, type AptManager, type DiskOwner } from "@everyos/system";
import type {
  DiskUtilityRequest,
  DiskUtilityPlan,
  DiskUtilityJob,
  DiskUtilitySnapshot,
  UtilityImage,
  UtilityFilesystem,
} from "@everyos/shared";
import { DiskUtilityJobSchema, UtilityImageSchema } from "@everyos/shared/schemas";
import {
  collectUtilityDevices,
  fingerprint,
  utilityDependencies,
  utilityHealth,
  utilityTools,
  utilityView,
  parseSanitizeStatus,
  UTILITY_DEPENDENCIES,
  verifyUtilityIdentity,
  type InternalDevice,
  type UtilityTools,
  type UtilityDependencyId,
} from "./disk-utility-inventory.ts";
import {
  benchmarkUtilityDevice,
  copyUtilityBytes,
  pinUtilityDevice,
  runUtilityTool,
} from "./disk-utility-runner.ts";

const MIB = 1024 ** 2;
const DESTRUCTIVE = new Set([
  "format",
  "partition-create",
  "partition-delete",
  "partition-resize",
  "table",
  "repair",
  "clone",
  "image-restore",
  "erase",
]);
const CANCELLABLE = new Set(["benchmark", "clone", "image-create", "image-restore", "check"]);
type StoredJob = { userId: string; job: DiskUtilityJob };
type StoredPlan = { userId: string; sessionId: string; plan: DiskUtilityPlan; fingerprint: string };
function deny(reason: string): never {
  throw new OperationError("policy_denied", reason);
}
const user = (actor: Actor) => {
  if (actor.kind !== "user") deny("DISK_USER_REQUIRED");
  return actor;
};
function fail(reason: string): never {
  throw new Error(reason);
}

export interface DiskUtilityOptions {
  /** Test harness only: every loop must be backed by a root-owned image in this marked directory. */
  fixture?: { root: string; devices: string[] };
  mode: "production" | "development";
  disks: DiskManager;
  apt: AptManager;
  logger: Logger;
  /** Engine paths include the custom data root and every running container's bind/volume source. */
  dockerPaths: () => Promise<{ paths: string[]; known: boolean }>;
  stateDir?: string;
}

/** Root-owned plans, a single storage writer, pinned devices, bounded jobs and restart evidence. */
export class DiskUtility {
  readonly #options: DiskUtilityOptions;
  readonly #root: string;
  readonly #jobs = new Map<string, StoredJob>();
  readonly #plans = new Map<string, StoredPlan>();
  readonly #ready: Promise<void>;
  #busy = false;
  #hardwarePending = false;
  #active: { job: DiskUtilityJob; controller: AbortController } | null = null;
  #mountWorkerPending() {
    return [...this.#jobs.values()].some(({ job }) => typeof job.result.mountWorker === "string");
  }

  constructor(options: DiskUtilityOptions) {
    this.#options = options;
    this.#root = options.stateDir ?? "/var/lib/everyos-agent/disk-utility";
    this.#ready =
      options.mode === "production" && process.platform === "linux" && process.getuid?.() === 0
        ? this.#initialize()
        : Promise.resolve();
  }

  async #initialize() {
    for (const path of [this.#root, join(this.#root, "jobs"), join(this.#root, "images")]) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      const info = await lstat(path);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        info.uid !== 0 ||
        (info.mode & 0o077) !== 0
      )
        fail("DISK_STATE_UNSAFE");
    }
    const jobFiles = (await readdir(join(this.#root, "jobs"))).filter((n) =>
      /^[a-f0-9-]{36}\.json$/.test(n),
    );
    if (jobFiles.length > 128) fail("DISK_STATE_UNSAFE");
    for (const name of jobFiles) {
      const value = JSON.parse(await readFile(join(this.#root, "jobs", name), "utf8")) as StoredJob;
      const job = DiskUtilityJobSchema.parse(value.job);
      if (typeof value.userId !== "string" || value.userId.length > 64) fail("DISK_STATE_UNSAFE");
      if (job.state === "running") {
        job.state = "interrupted";
        job.finishedAt = Date.now();
        job.error = "DISK_OPERATION_INTERRUPTED";
        job.cancellable = false;
        if (job.action === "erase" && job.result.hardwarePending === true)
          this.#hardwarePending = true;
        await this.#persist({ userId: value.userId, job });
        this.#options.logger.warn("Disk utility job interrupted by restart", {
          jobId: job.id,
          action: job.action,
          targetId: job.targetId,
          partial: job.partial,
        });
      }
      this.#jobs.set(job.id, { userId: value.userId, job });
    }
    const tools = await utilityTools();
    for (const record of this.#jobs.values()) await this.#cleanupAliases(record, tools);
    for (const name of await readdir(join(this.#root, "images"))) {
      if (!/^[a-f0-9-]{36}\.partial$/.test(name)) continue;
      const path = join(this.#root, "images", name);
      const info = await lstat(path);
      if (info.isFile() && !info.isSymbolicLink() && info.uid === 0 && info.nlink === 1)
        await rm(path);
    }
    this.#hardwarePending ||= [...this.#jobs.values()].some(
      (record) => record.job.result.hardwarePending === true,
    );
  }
  async #cleanupAliases(record: StoredJob, tools: UtilityTools) {
    for (const [key, uuid] of Object.entries(record.job.result)) {
      if (!key.startsWith("alias:") || typeof uuid !== "string") continue;
      try {
        await cleanupUtilityAlias(tools, key.slice(6), uuid);
        delete record.job.result[key];
      } catch {
        record.job.error = "DISK_ISOLATION_FAILED";
        if (record.job.state === "succeeded") record.job.state = "warning";
        this.#options.logger.warn("Owned disk isolation still has a holder", {
          jobId: record.job.id,
          targetId: record.job.targetId,
        });
      }
    }
  }
  #enabled() {
    return (
      this.#options.mode === "production" &&
      process.platform === "linux" &&
      process.getuid?.() === 0
    );
  }
  #reason() {
    return process.platform !== "linux"
      ? "linux-required"
      : this.#options.mode !== "production"
        ? "development-mode"
        : process.getuid?.() !== 0
          ? "root-required"
          : null;
  }
  async #persist(stored: StoredJob) {
    const path = join(this.#root, "jobs", `${stored.job.id}.json`);
    const file = await open(
      path + ".tmp",
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(JSON.stringify(stored));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(path + ".tmp", path);
    const directory = await open(
      join(this.#root, "jobs"),
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
  async #images(): Promise<UtilityImage[]> {
    if (!this.#enabled()) return [];
    const result: UtilityImage[] = [];
    for (const name of (await readdir(join(this.#root, "images")))
      .filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))
      .slice(0, 128)) {
      const image = UtilityImageSchema.parse(
        JSON.parse(await readFile(join(this.#root, "images", name), "utf8")),
      );
      const info = await lstat(join(this.#root, "images", `${image.id}.img`)).catch(() => null);
      if (
        info?.isFile() &&
        !info.isSymbolicLink() &&
        info.uid === 0 &&
        info.nlink === 1 &&
        info.size === image.sizeBytes
      )
        result.push(image);
    }
    return result;
  }
  async #inventory() {
    await this.#ready;
    const tools = await utilityTools();
    let isolationAvailable = false;
    if (tools.has("dmsetup")) {
      try {
        await runUtilityTool(tools, "dmsetup", ["version"], {
          signal: AbortSignal.timeout(2_000),
          timeoutMs: 2_000,
        });
        isolationAvailable = true;
      } catch {
        /* Capabilities remain read-only when the kernel cannot create exclusive aliases. */
      }
    }
    const protection = await this.#options.dockerPaths().catch(() => ({ paths: [], known: false }));
    const nodes =
      process.platform === "linux"
        ? await collectUtilityDevices({
            disks: this.#options.disks,
            tools,
            enabled: this.#enabled() && !this.#hardwarePending,
            protectedPaths: [
              "/",
              "/boot",
              "/var/lib/everyos",
              "/var/lib/docker",
              "/var/lib/containerd",
              this.#root,
              ...protection.paths,
            ],
            protectionKnown: protection.known,
            isolationAvailable,
            ...(this.#options.fixture ? { fixture: this.#options.fixture } : {}),
          })
        : [];
    return { tools, nodes, isolationAvailable };
  }
  async inspect(actor: Actor, targetId?: string): Promise<DiskUtilitySnapshot> {
    const { tools, nodes, isolationAvailable } = await this.#inventory();
    for (const record of this.#jobs.values()) {
      const unit = record.job.result.mountWorker;
      if (
        record.job.state !== "running" &&
        typeof unit === "string" &&
        unit.startsWith(`everyos-disk-unmount-${record.job.id}-`) &&
        (await unmountWorkerInactive(tools, unit))
      ) {
        delete record.job.result.mountWorker;
        await this.#persist(record);
      }
    }
    if (targetId) {
      const node = nodes.find((n) => n.id === targetId);
      if (!node) deny("DISK_TARGET_CHANGED");
      node.health = await utilityHealth(node, tools);
    }
    await this.#recoverSanitize(nodes, tools);
    return {
      source: "host",
      available: process.platform === "linux" && tools.has("lsblk"),
      reason: this.#hardwarePending
        ? "sanitize-recovery-required"
        : this.#mountWorkerPending() && !this.#busy
          ? "mount-recovery-required"
          : (this.#reason() ??
            (nodes.some(
              (node) =>
                node.protection.includes("storage-protection-unknown") ||
                node.protection.includes("docker-protection-unknown"),
            )
              ? "storage-protection-unknown"
              : !isolationAvailable
                ? "isolation-required"
                : null)),
      architecture: process.arch,
      devices: nodes.map((n) => ({
        ...utilityView(n),
        actions: this.#busy || this.#hardwarePending || this.#mountWorkerPending() ? [] : n.actions,
      })),
      images: await this.#images(),
      dependencies: utilityDependencies(
        tools,
        this.#enabled() &&
          typeof this.#options.apt.installDiskUtility === "function" &&
          ["apt-get", "apt-cache", "dpkg-query"].every((tool) => tools.has(tool)),
      ),
      jobs: [...this.#jobs.values()]
        .filter((j) => j.userId === user(actor).userId)
        .map((j) => ({ ...this.job(j.job.id, actor), output: j.job.output.slice(-3) }))
        .slice(-64),
    };
  }
  #stamp(nodes: InternalDevice[], ids: string[]) {
    const roots = new Set(nodes.filter((n) => ids.includes(n.id)).map((n) => n.rootKernel));
    return fingerprint(
      nodes
        .filter((n) => roots.has(n.rootKernel))
        .map((n) => [
          n.id,
          n.identity,
          n.sizeBytes,
          n.startBytes,
          n.fsType,
          n.uuid,
          n.table,
          n.mountpoints,
          n.mounts,
          n.protection,
          n.busy,
          n.readOnly,
          n.actions,
        ]),
    );
  }
  async plan(request: DiskUtilityRequest, actor: Actor): Promise<DiskUtilityPlan> {
    await this.#ready;
    if (!this.#enabled() || this.#hardwarePending || this.#mountWorkerPending())
      deny("DISK_HOST_UNAVAILABLE");
    const owner = user(actor);
    if (!owner.sessionId) deny("DISK_USER_REQUIRED");
    const { nodes, tools } = await this.#inventory();
    const target = nodes.find((n) => n.id === request.targetId) ?? null;
    const source = request.sourceId ? (nodes.find((n) => n.id === request.sourceId) ?? null) : null;
    const image = request.imageId
      ? ((await this.#images()).find((i) => i.id === request.imageId) ?? null)
      : null;
    this.#validate(request, target, source, image, nodes, tools);
    if (target && request.action === "partition-resize")
      await this.#resizeMinimum(target, request.sizeBytes!, tools);
    for (const [id, stored] of this.#plans)
      if (stored.plan.expiresAt < Date.now()) this.#plans.delete(id);
    if (this.#plans.size >= 128) throw new OperationError("busy", "DISK_TOO_MANY_PLANS");
    const plan: DiskUtilityPlan = {
      id: randomUUID(),
      action: request.action,
      target: target ? utilityView(target) : null,
      source: source ? utilityView(source) : null,
      image,
      request: structuredClone(request),
      confirmation: target
        ? `${target.path}:${target.id.slice(0, 8)}`
        : `INSTALL:${request.dependency}`,
      destructive: DESTRUCTIVE.has(request.action),
      expiresAt: Date.now() + 5 * 60_000,
      warnings: [
        ...(DESTRUCTIVE.has(request.action)
          ? ["data-loss", "backup-required", "interruption-may-damage"]
          : []),
        ...(request.action === "benchmark" ? ["read-only-cache-inclusive"] : []),
        ...(request.action === "erase"
          ? ["controller-wide-sanitize", "cannot-cancel", "keep-power-connected"]
          : []),
        ...(request.action === "check" && target?.fsType === "ntfs" ? ["ntfs-limited-check"] : []),
        ...(request.action === "image-create" ? ["image-vault-root-owned"] : []),
        ...(request.action === "format" &&
        nodes.some((n) => n.rootKernel === target?.rootKernel && n.mountpoints.length)
          ? ["unmount-family"]
          : []),
        ...(request.action === "mount" &&
        target?.mountpoints.length &&
        (!target.managed || (target.readOnly && !target.writeProtected))
          ? ["read-write-mount", "mount-location-changes"]
          : []),
        ...(request.action === "unmount" && !target?.managed ? ["external-unmount"] : []),
      ],
    };
    this.#plans.set(plan.id, {
      userId: owner.userId,
      sessionId: owner.sessionId,
      plan,
      fingerprint: this.#stamp(nodes, [request.targetId, request.sourceId ?? ""]),
    });
    return structuredClone(plan);
  }
  preview(id: string, actor: Actor): DiskUtilityPlan {
    const stored = this.#plans.get(id);
    const owner = user(actor);
    if (
      !stored ||
      stored.userId !== owner.userId ||
      stored.sessionId !== owner.sessionId ||
      stored.plan.expiresAt < Date.now()
    )
      deny("DISK_PLAN_EXPIRED");
    return structuredClone(stored.plan);
  }
  #validate(
    request: DiskUtilityRequest,
    target: InternalDevice | null,
    source: InternalDevice | null,
    image: UtilityImage | null,
    nodes: InternalDevice[],
    tools: UtilityTools,
  ) {
    if (request.action === "install") {
      if (
        request.targetId !== "dependencies" ||
        !request.dependency ||
        !Object.hasOwn(UTILITY_DEPENDENCIES, request.dependency) ||
        !this.#options.apt.installDiskUtility ||
        !["apt-get", "apt-cache", "dpkg-query"].every((tool) => tools.has(tool)) ||
        (request.dependency === "udev" && !tools.has("systemd-run"))
      )
        deny("DISK_DEPENDENCY_UNSUPPORTED");
      return;
    }
    if (!target) deny("DISK_TARGET_CHANGED");
    if (!target.actions.includes(request.action))
      deny(
        target.protected
          ? "DISK_PROTECTED"
          : target.writeProtected
            ? "DISK_WRITE_PROTECTED"
            : target.busy
              ? "DISK_BUSY"
              : "DISK_OPERATION_UNSUPPORTED",
      );
    if (
      request.action === "format" &&
      (!request.filesystem || !target.formats.includes(request.filesystem))
    )
      deny("DISK_FILESYSTEM_UNSUPPORTED");
    if (request.action === "format" || request.action === "label")
      this.#validateLabel(
        request.label ?? "",
        request.action === "format" ? request.filesystem! : (target.fsType as UtilityFilesystem),
      );
    if (request.action === "table" && request.table !== "gpt" && request.table !== "dos")
      deny("DISK_PARTITION_LAYOUT_INVALID");
    if (request.action === "partition-create" || request.action === "partition-resize") {
      const parent = target.kind === "disk" ? target : nodes.find((n) => n.id === target.parentId);
      const start = request.action === "partition-create" ? request.startBytes : target.startBytes;
      const size = request.sizeBytes;
      if (
        !parent ||
        start === undefined ||
        size === undefined ||
        size < MIB ||
        start < MIB ||
        start % parent.sectorBytes ||
        size % parent.sectorBytes ||
        start + size > parent.sizeBytes - MIB ||
        (parent.table === "dos" && (start + size) / parent.sectorBytes > 0xffffffff) ||
        nodes.some(
          (n) =>
            n.parentId === parent.id &&
            n.id !== (request.action === "partition-resize" ? target.id : "") &&
            start < n.startBytes + n.sizeBytes &&
            start + size > n.startBytes,
        )
      )
        deny("DISK_PARTITION_LAYOUT_INVALID");
    }
    if (request.action === "clone") {
      if (
        !source ||
        source.rootKernel === target.rootKernel ||
        source.kind !== target.kind ||
        !source.actions.includes("image-create") ||
        source.sizeBytes > target.sizeBytes
      )
        deny("DISK_CLONE_TARGET_INVALID");
      if (
        source.kind === "disk" &&
        source.table === "gpt" &&
        source.sizeBytes !== target.sizeBytes &&
        !tools.has("sgdisk")
      )
        deny("DISK_DEPENDENCY_MISSING");
    }
    if (
      request.action === "image-restore" &&
      (!image ||
        image.kind !== target.kind ||
        image.sizeBytes > target.sizeBytes ||
        (target.kind === "disk" &&
          image.table === "gpt" &&
          image.sizeBytes !== target.sizeBytes &&
          !tools.has("sgdisk")))
    )
      deny("DISK_IMAGE_TARGET_INVALID");
    if (request.action === "image-create" && !request.imageName) deny("DISK_IMAGE_NAME_REQUIRED");
    if (request.action === "mount" && typeof request.persistent !== "boolean")
      deny("DISK_MOUNT_MODE_REQUIRED");
  }
  #validateLabel(label: string, fs: UtilityFilesystem) {
    const limit = { ext4: 16, exfat: 15, vfat: 11, ntfs: 32, xfs: 12, btrfs: 255 }[fs];
    if (
      label.startsWith("-") ||
      !limit ||
      (fs === "exfat" || fs === "ntfs" ? label.length : Buffer.byteLength(label)) > limit ||
      ((fs === "exfat" || fs === "ntfs") && /["*/:<>?\\|]/.test(label)) ||
      (fs === "vfat" && !/^[A-Z0-9 _-]*$/.test(label))
    )
      deny("DISK_LABEL_INVALID");
  }
  async #resizeMinimum(target: InternalDevice, size: number, tools: UtilityTools) {
    if (size >= target.sizeBytes && target.fsType === "ext4") return;
    const signal = AbortSignal.timeout(20_000);
    if (target.fsType === "ext4") {
      const [minimum, header] = await Promise.all([
        runUtilityTool(tools, "resize2fs", ["-P", target.path], { signal, timeoutMs: 20_000 }),
        runUtilityTool(tools, "dumpe2fs", ["-h", target.path], { signal, timeoutMs: 20_000 }),
      ]);
      const blocks = Number(/minimum size of the filesystem:\s*(\d+)/i.exec(minimum.output)?.[1]);
      const blockSize = Number(/^Block size:\s*(\d+)/m.exec(header.output)?.[1]);
      if (!blocks || !blockSize || size < blocks * blockSize + 16 * MIB)
        deny("DISK_RESIZE_TOO_SMALL");
    } else {
      await runUtilityTool(
        tools,
        "ntfsresize",
        size < target.sizeBytes
          ? ["--no-action", "--size", String(size), target.path]
          : ["--info", "--no-action", target.path],
        { signal, timeoutMs: 20_000 },
      );
    }
  }
  async mountControl<T>(
    uuid: string,
    action: "mount" | "unmount",
    run: () => Promise<T>,
  ): Promise<T> {
    return this.exclusive(async () => {
      if (this.#enabled() && this.#options.disks.source === "host") {
        const { nodes } = await this.#inventory();
        const matches = nodes.filter((node) => node.uuid === uuid);
        const node = matches.find((entry) => entry.managed) ?? matches[0];
        if (node?.protected || node?.busy)
          throw new DiskError("protected-storage", "System or Docker storage is protected");
        if (!node && action === "mount")
          throw new DiskError("not-found", "No current volume has this UUID");
      }
      return run();
    });
  }
  /** Settings mount/unmount use the same root-agent writer lock as long-running utility jobs. */
  async exclusive<T>(run: () => Promise<T>): Promise<T> {
    await this.#ready;
    if (this.#busy || this.#hardwarePending || this.#mountWorkerPending())
      throw new OperationError("busy", "DISK_BUSY");
    this.#busy = true;
    try {
      return await run();
    } finally {
      this.#busy = false;
    }
  }
  async start(
    params: { id: string; confirmation: string; acknowledged: true },
    actor: Actor,
    owner: DiskOwner | null,
  ): Promise<DiskUtilityJob> {
    await this.#ready;
    const plan = this.preview(params.id, actor);
    const stored = this.#plans.get(plan.id)!;
    if (
      !this.#enabled() ||
      params.acknowledged !== true ||
      params.confirmation !== plan.confirmation
    )
      deny("DISK_CONFIRMATION_REQUIRED");
    if (this.#busy || this.#hardwarePending || this.#mountWorkerPending())
      throw new OperationError("busy", "DISK_BUSY");
    this.#busy = true;
    try {
      const { nodes, tools } = await this.#inventory();
      const target = nodes.find((n) => n.id === plan.request.targetId) ?? null;
      const source = nodes.find((n) => n.id === plan.request.sourceId) ?? null;
      const image = plan.request.imageId
        ? ((await this.#images()).find((i) => i.id === plan.request.imageId) ?? null)
        : null;
      if (
        stored.fingerprint !==
        this.#stamp(nodes, [plan.request.targetId, plan.request.sourceId ?? ""])
      )
        deny("DISK_PLAN_STALE");
      this.#validate(plan.request, target, source, image, nodes, tools);
      const job: DiskUtilityJob = {
        id: randomUUID(),
        action: plan.action,
        target: target?.path ?? plan.request.dependency!,
        targetId: plan.request.targetId,
        state: "running",
        stage: "preparing",
        bytesDone: 0,
        bytesTotal: null,
        percent: null,
        startedAt: Date.now(),
        finishedAt: null,
        cancellable: CANCELLABLE.has(plan.action),
        partial: false,
        error: null,
        output: [],
        result: {},
      };
      const record = { userId: user(actor).userId, job };
      await this.#persist(record);
      this.#jobs.set(job.id, record);
      this.#plans.delete(plan.id);
      const controller = new AbortController();
      this.#active = { job, controller };
      void this.#execute(plan, target, source, nodes, tools, owner, job, controller.signal)
        .then(() => {
          if (job.state === "running") job.state = "succeeded";
          job.percent = 100;
          job.partial = false;
        })
        .catch((error: unknown) => {
          job.state =
            controller.signal.aborted &&
            controller.signal.reason instanceof Error &&
            controller.signal.reason.message === "DISK_CANCELLED"
              ? "cancelled"
              : "failed";
          job.error =
            error instanceof DiskError
              ? ((
                  {
                    busy: "DISK_UNMOUNT_BUSY",
                    "mounted-elsewhere": "DISK_MOUNT_CHANGED",
                    "system-disk": "DISK_PROTECTED",
                    "mount-failed": "DISK_MOUNT_FAILED",
                    "not-found": "DISK_TARGET_CHANGED",
                  } as Record<string, string>
                )[error.kind] ?? "DISK_OPERATION_FAILED")
              : error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
                ? error.message
                : ((
                    {
                      ENODEV: "DISK_TARGET_CHANGED",
                      ENXIO: "DISK_TARGET_CHANGED",
                      EIO: "DISK_IO_ERROR",
                      EACCES: "DISK_PERMISSION_DENIED",
                      EPERM: "DISK_PERMISSION_DENIED",
                      ENOSPC: "DISK_IMAGE_SPACE_REQUIRED",
                    } as Record<string, string>
                  )[(error as NodeJS.ErrnoException)?.code ?? ""] ?? "DISK_OPERATION_FAILED");
          const output = (error as { output?: unknown })?.output;
          if (typeof output === "string")
            job.output.push(
              ...output
                .split(/[\r\n]/)
                .filter(Boolean)
                .slice(-20)
                .map((s) => s.slice(0, 512)),
            );
        })
        .finally(async () => {
          await this.#cleanupAliases(record, tools);
          job.finishedAt = Date.now();
          job.cancellable = false;
          job.output = job.output.slice(-64);
          this.#active = null;
          this.#busy = false;
          this.#options.logger.info("Disk utility job completed", {
            jobId: job.id,
            action: job.action,
            targetId: job.targetId,
            userId: record.userId,
            state: job.state,
            error: job.error,
            partial: job.partial,
            bytesDone: job.bytesDone,
          });
          await this.#persist(record).catch((error: unknown) =>
            this.#options.logger.error("Disk utility job persistence failed", {
              jobId: job.id,
              error,
            }),
          );
          if (this.#jobs.size > 64) {
            const oldest = [...this.#jobs.values()]
              .filter(
                ({ job }) =>
                  job.finishedAt !== null &&
                  !job.result.mountWorker &&
                  !job.result.hardwarePending &&
                  !Object.keys(job.result).some((key) => key.startsWith("alias:")),
              )
              .sort((a, b) => a.job.startedAt - b.job.startedAt)[0]?.job.id;
            if (oldest) {
              this.#jobs.delete(oldest);
              await rm(join(this.#root, "jobs", `${oldest}.json`), { force: true });
            }
          }
        });
      return structuredClone(job);
    } catch (error) {
      this.#busy = false;
      throw error;
    }
  }
  job(id: string, actor: Actor): DiskUtilityJob {
    const record = this.#jobs.get(id);
    if (!record || record.userId !== user(actor).userId)
      throw new OperationError("not_found", "DISK_JOB_NOT_FOUND");
    const view = structuredClone(record.job);
    if (this.#active?.job.id === id && view.finishedAt === null) view.state = "running";
    return view;
  }
  cancel(id: string, actor: Actor): DiskUtilityJob {
    const job = this.job(id, actor);
    if (job.state !== "running") return job;
    if (!job.cancellable || this.#active?.job.id !== id) deny("DISK_CANNOT_CANCEL");
    this.#active.controller.abort(new Error("DISK_CANCELLED"));
    return this.job(id, actor);
  }

  async #execute(
    plan: DiskUtilityPlan,
    target: InternalDevice | null,
    source: InternalDevice | null,
    nodes: InternalDevice[],
    tools: UtilityTools,
    owner: DiskOwner | null,
    job: DiskUtilityJob,
    signal: AbortSignal,
  ) {
    const request = plan.request;
    if (request.action === "install") {
      job.stage = "installing";
      const result = await this.#options.apt.installDiskUtility!(
        request.dependency as UtilityDependencyId,
        signal,
      );
      if (!result.ok)
        fail(result.busy ? "DISK_PACKAGE_MANAGER_BUSY" : "DISK_DEPENDENCY_INSTALL_FAILED");
      const installed = await utilityTools();
      if (
        !UTILITY_DEPENDENCIES[request.dependency as UtilityDependencyId].tools.every((tool) =>
          installed.has(tool),
        )
      )
        fail("DISK_DEPENDENCY_INSTALL_FAILED");
      return;
    }
    if (!target) fail("DISK_TARGET_CHANGED");
    const parent = target.kind === "part" ? nodes.find((n) => n.id === target.parentId)! : target;
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    let checking = false;
    const verify = async () => {
      await verifyUtilityIdentity(parent);
      if (source)
        await verifyUtilityIdentity(
          nodes.find((n) => n.rootKernel === source.rootKernel && n.kind === "disk")!,
        );
    };
    const watcher = setInterval(() => {
      if (checking) return;
      checking = true;
      void verify()
        .catch(() => controller.abort(new Error("DISK_TARGET_CHANGED")))
        .finally(() => {
          checking = false;
        });
    }, 500);
    watcher.unref();
    const log = (line: string) => {
      job.output.push(line);
      job.output = job.output.slice(-64);
    };
    const tool = async (
      name: string,
      args: string[],
      fd?: number,
      ok?: number[],
      input?: string,
    ) => {
      await verify();
      combined.throwIfAborted();
      job.stage = name;
      return runUtilityTool(tools, name, args, {
        signal: combined,
        progress: log,
        ...(fd === undefined ? {} : { fd }),
        ...(ok ? { ok } : {}),
        ...(input ? { input } : {}),
      });
    };
    let handle: FileHandle | null = null;
    const alias = <T>(node: InternalDevice, run: (mapped: FileHandle) => Promise<T>) =>
      withUtilityAlias(
        node,
        tools,
        {
          jobId: job.id,
          signal: combined,
          remember: async (name, uuid) => {
            job.result[`alias:${name}`] = uuid;
            await this.#persist(this.#jobs.get(job.id)!);
          },
        },
        run,
      );
    const changed = async () => {
      job.partial = true;
      await this.#persist(this.#jobs.get(job.id)!);
    };
    const probe = async () => {
      await verify();
      const pinned = await pinUtilityDevice(parent, false);
      try {
        await tool("partprobe", ["/proc/self/fd/3"], pinned.fd);
      } finally {
        await pinned.close();
      }
    };
    try {
      if (["mount", "unmount", "eject"].includes(request.action)) {
        job.stage = request.action;
        if (request.action === "mount") {
          const writable = !target.writeProtected && (!target.managed || target.readOnly);
          if (
            target.mountpoints.length &&
            (!target.managed || (target.readOnly && !target.writeProtected))
          ) {
            await this.#detach([target], nodes, tools, job, combined);
            const fresh = await this.#inventory();
            if (fresh.nodes.find((n) => n.id === target.id)?.mountpoints.length)
              fail("DISK_MOUNT_CHANGED");
            this.#validate(
              request,
              fresh.nodes.find((n) => n.id === target.id) ?? null,
              null,
              null,
              fresh.nodes,
              fresh.tools,
            );
          }
          await this.#options.disks.mount(target.uuid!, request.persistent!, owner, combined);
          const mounted = (await this.#inventory()).nodes.find((n) => n.id === target.id);
          if (!mounted?.managed || !mounted.mountpoints.length) fail("DISK_MOUNT_FAILED");
          if (writable && mounted.readOnly) fail("DISK_READ_ONLY");
        } else if (request.action === "unmount")
          await this.#detach([target], nodes, tools, job, combined);
        else
          for (const node of nodes.filter((n) => n.rootKernel === target.rootKernel && n.managed)) {
            await verify();
            await this.#options.disks.unmount(node.uuid!, combined);
          }
        return;
      }
      if (request.action === "format") {
        if (nodes.some((n) => n.rootKernel === target.rootKernel && n.mountpoints.length))
          await this.#detach(
            nodes.filter((n) => n.rootKernel === target.rootKernel),
            nodes,
            tools,
            job,
            combined,
          );
        const fresh = await this.#inventory();
        if (fresh.nodes.some((n) => n.rootKernel === target.rootKernel && n.mountpoints.length))
          fail("DISK_MOUNT_CHANGED");
        this.#validate(
          request,
          fresh.nodes.find((n) => n.id === target.id) ?? null,
          null,
          null,
          fresh.nodes,
          fresh.tools,
        );
      }
      if (
        request.action === "benchmark" ||
        request.action === "image-create" ||
        request.action === "erase" ||
        request.action === "check"
      ) {
        handle = await pinUtilityDevice(
          target,
          request.action === "erase",
          request.action === "erase" || request.action === "image-create",
        );
        if (request.action === "benchmark") {
          job.stage = "read-benchmark";
          await benchmarkUtilityDevice(handle, target.sizeBytes, job, combined);
        } else if (request.action === "image-create")
          await this.#copy(plan, target, source, handle, tools, job, combined, verify, log);
        else if (request.action === "erase")
          await this.#sanitize(target, handle, tools, job, combined, log);
        else await this.#filesystem(request, target, handle, tool, job);
        return;
      }
      if (request.action === "clone" || request.action === "image-restore") {
        await alias(target, (mapped) =>
          this.#copy(plan, target, source, mapped, tools, job, combined, verify, log),
        );
        if (target.kind === "disk") await probe();
        await this.#notifyDevice(parent, tools, job, combined);
        return;
      }
      await changed();
      if (request.action === "table" || request.action.startsWith("partition-")) {
        const size = request.sizeBytes!;
        if (request.action === "partition-resize" && size < target.sizeBytes)
          await alias(target, (mapped) => this.#filesystem(request, target, mapped, tool, job));
        await alias(parent, async (mapped) => {
          const path = "/proc/self/fd/3";
          const tableFlags = [
            "--no-reread",
            "--no-tell-kernel",
            "--wipe",
            "never",
            "--wipe-partitions",
            "never",
          ];
          if (request.action === "table") {
            await tool("wipefs", ["--all", "--force", path], mapped.fd);
            await runUtilityTool(tools, "sfdisk", [...tableFlags, path], {
              signal: combined,
              fd: mapped.fd,
              progress: log,
              input: `label: ${request.table}\n`,
            });
          }
          if (request.action === "partition-create")
            await runUtilityTool(tools, "sfdisk", [...tableFlags, "--append", path], {
              signal: combined,
              fd: mapped.fd,
              progress: log,
              input: `start=${request.startBytes! / parent.sectorBytes}, size=${size / parent.sectorBytes}, type=L\n`,
            });
          if (request.action === "partition-delete")
            await tool(
              "sfdisk",
              [...tableFlags, "--delete", path, String(target.partitionNumber)],
              mapped.fd,
            );
          if (request.action === "partition-resize") {
            await runUtilityTool(
              tools,
              "sfdisk",
              [
                "--no-reread",
                "--no-tell-kernel",
                "--wipe",
                "never",
                "--wipe-partitions",
                "never",
                "-N",
                String(target.partitionNumber),
                path,
              ],
              {
                signal: combined,
                fd: mapped.fd,
                progress: log,
                input: `start=${target.startBytes / parent.sectorBytes}, size=${size / parent.sectorBytes}\n`,
              },
            );
          }
        });
        await probe();
        if (request.action === "partition-resize" && size >= target.sizeBytes) {
          const fresh = (await this.#inventory()).nodes.find(
            (n) =>
              n.rootKernel === parent.rootKernel &&
              n.partitionNumber === target.partitionNumber &&
              n.startBytes === target.startBytes &&
              n.sizeBytes === size,
          );
          if (!fresh) fail("DISK_TARGET_CHANGED");
          await alias(fresh, (mapped) => this.#filesystem(request, fresh, mapped, tool, job));
        }
      } else {
        await alias(target, (mapped) => this.#filesystem(request, target, mapped, tool, job));
        if (request.action === "format" && target.kind === "disk") await probe();
        if (request.action === "format" && target.kind === "part") {
          const windows =
            request.filesystem === "vfat" ||
            request.filesystem === "exfat" ||
            request.filesystem === "ntfs";
          const type =
            parent.table === "gpt"
              ? windows
                ? "EBD0A0A2-B9E5-4433-87C0-68B6B72699C7"
                : "0FC63DAF-8483-4772-8E79-3D69D8477DE4"
              : request.filesystem === "vfat"
                ? "0c"
                : windows
                  ? "07"
                  : "83";
          await alias(parent, (mapped) =>
            tool(
              "sfdisk",
              [
                "--no-reread",
                "--no-tell-kernel",
                "--part-type",
                "/proc/self/fd/3",
                String(target.partitionNumber),
                type,
              ],
              mapped.fd,
            ),
          );
          await probe();
        }
      }
      await this.#notifyDevice(parent, tools, job, combined);
    } finally {
      clearInterval(watcher);
      await handle?.close();
    }
  }

  async #filesystem(
    request: DiskUtilityRequest,
    target: InternalDevice,
    handle: FileHandle,
    tool: (
      name: string,
      args: string[],
      fd?: number,
      ok?: number[],
      input?: string,
    ) => Promise<{ output: string; code: number }>,
    job: DiskUtilityJob,
  ) {
    const path = "/proc/self/fd/3";
    if (request.action === "format") {
      await tool("wipefs", ["--all", "--force", path], handle.fd);
      const label = request.label ?? "";
      const commands: Record<UtilityFilesystem, [string, string[]]> = {
        ext4: ["mkfs.ext4", ["-F", "-L", label, path]],
        exfat: ["mkfs.exfat", ["-L", label, path]],
        vfat: ["mkfs.fat", ["-F", "32", "-n", label, path]],
        ntfs: ["mkfs.ntfs", ["-Q", "-L", label, path]],
        xfs: ["mkfs.xfs", ["-f", "-L", label, path]],
        btrfs: ["mkfs.btrfs", ["-f", "-L", label, path]],
      };
      const command = commands[request.filesystem!];
      await tool(command[0], command[1], handle.fd);
    } else if (request.action === "partition-resize") {
      if (target.fsType === "ext4") {
        await tool("e2fsck", ["-f", "-p", path], handle.fd, [0, 1, 2]);
        await tool("resize2fs", [path, `${Math.floor(request.sizeBytes! / 1024)}K`], handle.fd);
      } else {
        await tool(
          "ntfsresize",
          ["--size", String(request.sizeBytes!), path],
          handle.fd,
          undefined,
          "y\n",
        );
        job.state = "warning";
        job.result.ntfsChkdskRequired = true;
      }
    } else if (request.action === "check" || request.action === "repair") {
      const repair = request.action === "repair";
      const checks: Record<string, [string, string[], number[]]> = {
        ext4: ["e2fsck", ["-f", repair ? "-p" : "-n", path], [0, 1, 2, ...(repair ? [] : [4])]],
        exfat: ["fsck.exfat", [repair ? "-p" : "-n", path], [0, 1, ...(repair ? [] : [4])]],
        vfat: ["fsck.fat", [repair ? "-a" : "-n", path], [0, 1]],
        ntfs: ["ntfsfix", ["--no-action", path], [0]],
        xfs: ["xfs_repair", [...(repair ? [] : ["-n"]), path], repair ? [0] : [0, 1]],
        btrfs: ["btrfs", ["check", "--readonly", path], [0, 1]],
      };
      const command = checks[target.fsType!]!;
      const result = await tool(command[0], command[1], handle.fd, command[2]);
      if (result.code !== 0) {
        job.state = "warning";
        job.result.checkExitCode = result.code;
      }
    } else if (request.action === "label") {
      const label = request.label ?? "";
      const labels: Record<string, [string, string[]]> = {
        ext4: ["e2label", [path, label]],
        exfat: ["tune.exfat", ["-L", label, path]],
        vfat: ["fatlabel", [...(label ? [] : ["--reset"]), path, ...(label ? [label] : [])]],
        ntfs: ["ntfslabel", [path, label]],
        xfs: ["xfs_admin", ["-L", label || "--", path]],
        btrfs: ["btrfs", ["filesystem", "label", path, label]],
      };
      const command = labels[target.fsType!]!;
      await tool(command[0], command[1], handle.fd);
    }
    await handle.sync();
  }
  async #detach(
    selected: InternalDevice[],
    original: InternalDevice[],
    tools: UtilityTools,
    job: DiskUtilityJob,
    signal: AbortSignal,
  ) {
    const roots = new Set(selected.map((n) => n.rootKernel));
    const family = original.filter((n) => roots.has(n.rootKernel));
    const geometry = (nodes: InternalDevice[]) =>
      fingerprint(
        nodes.map((n) => [n.id, n.identity, n.sizeBytes, n.startBytes, n.fsType, n.uuid, n.table]),
      );
    const check = async () => {
      signal.throwIfAborted();
      const live = (await this.#inventory()).nodes.filter((n) => roots.has(n.rootKernel));
      if (
        geometry(live) !== geometry(family) ||
        live.some((n) => n.protected || n.busy) ||
        live.some((n) =>
          n.mounts.some((m) => !family.some((old) => old.mounts.some((p) => p.line === m.line))),
        )
      )
        fail("DISK_MOUNT_CHANGED");
      return live;
    };
    job.stage = "unmounting";
    for (const node of selected) {
      let live = (await check()).find((n) => n.id === node.id)!;
      if (live.managed && live.uuid) {
        await this.#options.disks.unmount(live.uuid, signal);
        job.result.mountsChanged = true;
        live = (await check()).find((n) => n.id === node.id)!;
      }
      for (const mount of live.mounts) {
        await check();
        await unmountUtilityVolume(mount, tools, {
          jobId: job.id,
          signal,
          fixture: Boolean(this.#options.fixture),
          remember: async (unit) => {
            if (unit) job.result.mountWorker = unit;
            else delete job.result.mountWorker;
            await this.#persist(this.#jobs.get(job.id)!);
          },
        });
        job.result.mountsChanged = true;
      }
    }
    const live = await check();
    if (live.some((n) => selected.some((s) => s.id === n.id) && n.mountpoints.length))
      fail("DISK_UNMOUNT_BUSY");
  }

  async #notifyDevice(
    node: InternalDevice,
    tools: UtilityTools,
    job: DiskUtilityJob,
    signal: AbortSignal,
  ) {
    if (this.#options.fixture) return;
    if (!tools.has("udevadm") || !tools.has("systemd-run")) return;
    job.stage = "refreshing-device";
    const paths = [`/sys/class/block/${node.kernel}`];
    for (const child of (await readdir(paths[0]!)).slice(0, 512)) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(child)) continue;
      const partition = await readFile(`${paths[0]}/${child}/partition`, "utf8").catch(() => "");
      if (/^\d+\s*$/.test(partition)) paths.push(`${paths[0]}/${child}`);
    }
    // PID 1 performs this one fixed metadata notification outside ProtectKernelTunables' /sys bind.
    await runUtilityTool(
      tools,
      "systemd-run",
      [
        "--quiet",
        "--wait",
        "--collect",
        "--service-type=exec",
        `--unit=everyos-disk-probe-${job.id}`,
        "--property=RuntimeMaxSec=15",
        "--",
        tools.get("udevadm")!,
        "trigger",
        "--action=change",
        ...paths,
      ],
      { signal, timeoutMs: 20_000 },
    );
    await runUtilityTool(tools, "udevadm", ["settle", "--timeout=10"], {
      signal,
      timeoutMs: 15_000,
    });
  }

  async #copy(
    plan: DiskUtilityPlan,
    target: InternalDevice,
    source: InternalDevice | null,
    targetHandle: FileHandle,
    tools: UtilityTools,
    job: DiskUtilityJob,
    signal: AbortSignal,
    verify: () => Promise<void>,
    log: (line: string) => void,
  ) {
    const request = plan.request;
    let input: FileHandle | null = null;
    let output: FileHandle | null = null;
    let partial: string | null = null;
    let exclusiveOutput: FileHandle | null = null;
    const imageId = randomUUID();
    try {
      let size: number;
      if (request.action === "image-create") {
        if ((await this.#images()).length >= 128) fail("DISK_IMAGE_LIMIT");
        const capacity = await statfs(join(this.#root, "images"));
        if (capacity.bavail * (capacity.frsize || capacity.bsize) < target.sizeBytes + 128 * MIB)
          fail("DISK_IMAGE_SPACE_REQUIRED");
        size = target.sizeBytes;
        input = targetHandle;
        partial = join(this.#root, "images", `${imageId}.partial`);
        output = await open(
          partial,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
          0o600,
        );
      } else if (request.action === "clone") {
        input = await pinUtilityDevice(source!, false, true);
        output = targetHandle;
        size = source!.sizeBytes;
      } else {
        const image = plan.image!;
        input = await open(
          join(this.#root, "images", `${image.id}.img`),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        const info = await input.stat();
        if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || info.size !== image.sizeBytes)
          fail("DISK_IMAGE_INVALID");
        job.stage = "verifying-image";
        job.bytesTotal = image.sizeBytes;
        const hash = createHash("sha256");
        const buffer = Buffer.alloc(4 * MIB);
        let offset = 0;
        while (offset < image.sizeBytes) {
          signal.throwIfAborted();
          const read = await input.read(
            buffer,
            0,
            Math.min(buffer.length, image.sizeBytes - offset),
            offset,
          );
          if (!read.bytesRead) fail("DISK_IMAGE_INVALID");
          hash.update(buffer.subarray(0, read.bytesRead));
          offset += read.bytesRead;
          job.bytesDone = offset;
        }
        if (hash.digest("hex") !== image.sha256) fail("DISK_IMAGE_CHECKSUM_FAILED");
        size = image.sizeBytes;
        output = targetHandle;
      }
      await verify();
      if (request.action !== "image-create") {
        job.partial = true;
        await this.#persist(this.#jobs.get(job.id)!);
        await runUtilityTool(tools, "wipefs", ["--all", "--force", "/proc/self/fd/3"], {
          signal,
          fd: targetHandle.fd,
          progress: log,
        });
      }
      job.stage = "copying";
      job.bytesTotal = size;
      job.bytesDone = 0;
      if (request.action !== "image-create") {
        exclusiveOutput = await open(
          `/proc/self/fd/${targetHandle.fd}`,
          constants.O_RDWR | constants.O_EXCL,
        );
        if ((await exclusiveOutput.stat()).rdev !== (await targetHandle.stat()).rdev)
          fail("DISK_ISOLATION_FAILED");
      }
      const sha256 = await copyUtilityBytes(input, exclusiveOutput ?? output, size, {
        signal,
        verify,
        progress: (bytes) => {
          job.bytesDone = bytes;
          job.percent = (bytes / size) * 100;
        },
      });
      await exclusiveOutput?.close();
      exclusiveOutput = null;
      if (request.action === "image-create") {
        const image: UtilityImage = {
          id: imageId,
          name: request.imageName!,
          sizeBytes: size,
          sha256,
          kind: target.kind,
          table: target.kind === "disk" ? target.table : null,
          createdAt: Date.now(),
        };
        await output.close();
        output = null;
        await rename(partial!, join(this.#root, "images", `${imageId}.img`));
        partial = null;
        await writeFile(join(this.#root, "images", `${imageId}.json`), JSON.stringify(image), {
          flag: "wx",
          mode: 0o600,
        });
        job.result.imageId = imageId;
      } else if (
        (source?.table ?? plan.image?.table) === "gpt" &&
        target.kind === "disk" &&
        size < target.sizeBytes
      ) {
        job.stage = "relocating-gpt-backup";
        await runUtilityTool(tools, "sgdisk", ["--move-second-header", "/proc/self/fd/3"], {
          signal,
          fd: targetHandle.fd,
          progress: log,
        });
      }
      job.result.sha256 = sha256;
    } finally {
      await exclusiveOutput?.close();
      if (input && input !== targetHandle) await input.close();
      if (output && output !== targetHandle) await output.close();
      if (partial) await rm(partial, { force: true });
    }
  }

  async #sanitize(
    target: InternalDevice,
    handle: FileHandle,
    tools: UtilityTools,
    job: DiskUtilityJob,
    signal: AbortSignal,
    log: (line: string) => void,
  ) {
    job.partial = true;
    job.stage = "nvme-sanitize";
    job.result.hardwarePending = true;
    this.#hardwarePending = true;
    await this.#persist(this.#jobs.get(job.id)!);
    // Block erase only: no ATA passwords, frozen-state workarounds, firmware flags or crypto-key changes.
    await runUtilityTool(tools, "nvme", ["sanitize", "/proc/self/fd/3", "--sanact=2"], {
      fd: handle.fd,
      signal,
      timeoutMs: 30_000,
      progress: log,
    });
    const deadline = Date.now() + 24 * 60 * 60_000;
    while (Date.now() < deadline) {
      await verifyUtilityIdentity(target);
      const output = await runUtilityTool(
        tools,
        "nvme",
        ["sanitize-log", "/proc/self/fd/3", "--output-format=json"],
        { fd: handle.fd, signal, timeoutMs: 10_000 },
      );
      const status = parseSanitizeStatus(JSON.parse(output.output));
      if (!status) fail("DISK_SANITIZE_STATUS_UNKNOWN");
      job.percent = status.percent;
      if (status.state === "succeeded") {
        job.result.hardwarePending = false;
        this.#hardwarePending = false;
        return;
      }
      if (status.state === "failed") {
        job.result.hardwarePending = false;
        this.#hardwarePending = false;
        fail("DISK_SANITIZE_FAILED");
      }
      if (status.state !== "running") fail("DISK_SANITIZE_STATUS_UNKNOWN");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    fail("DISK_SANITIZE_STATUS_UNKNOWN");
  }
  async #recoverSanitize(nodes: InternalDevice[], tools: UtilityTools) {
    if (!this.#hardwarePending || this.#active?.job.action === "erase") return;
    const pending = [...this.#jobs.values()].find(
      (r) => r.job.action === "erase" && r.job.result.hardwarePending === true,
    );
    const node = nodes.find((n) => n.id === pending?.job.targetId);
    if (!pending || !node || !tools.has("nvme")) return;
    try {
      const result = await runUtilityTool(
        tools,
        "nvme",
        ["sanitize-log", node.path, "--output-format=json"],
        { signal: AbortSignal.timeout(10_000), timeoutMs: 10_000 },
      );
      const status = parseSanitizeStatus(JSON.parse(result.output));
      if (!status || status.state === "idle") return;
      if (status.state === "running") {
        pending.job.percent = status.percent;
        return;
      }
      pending.job.state = status.state === "succeeded" ? "succeeded" : "interrupted";
      pending.job.error = status.state === "succeeded" ? null : "DISK_OPERATION_INTERRUPTED";
      pending.job.result.hardwarePending = false;
      pending.job.percent = status.state === "succeeded" ? 100 : null;
      if (status.state === "succeeded") pending.job.partial = false;
      this.#hardwarePending = false;
      await this.#persist(pending);
      this.#options.logger.info("Disk sanitize hardware status reconciled", {
        jobId: pending.job.id,
        state: pending.job.state,
        targetId: node.id,
      });
    } catch {
      /* Retain the write quarantine until the controller positively reports completion. */
    }
  }
}
