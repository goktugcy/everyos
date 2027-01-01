import { installLinuxBackupEngine } from "./linux-backup-install.ts";
import { createRemoteAccessHandlers } from "./remote-access.ts";
import { networkSharingHandlers, type NetworkSharing } from "./network-sharing.ts";
import {
  OperationError,
  type OperationHandlers,
  type OperationContext,
} from "@everyos/agent-protocol";
import { SelfUpdateManager } from "@everyos/release";
import {
  POWER_DELAY_SECONDS,
  roleHasPermission,
  type ProcessList,
  type SystemInfo,
} from "@everyos/shared";
import {
  createAptManager,
  createSoftwareManager,
  packageHistoryMetadata,
  SoftwareError,
  type AptManager,
  type SoftwareManagerApi,
  type UsageSource,
  collectHardware,
  collectPower,
  collectRebootStatus,
  createBootMarker,
  collectMetrics,
  collectNetwork,
  collectProcesses,
  collectProcessDetail,
  collectSockets,
  collectStorage,
  collectSystemInfo,
  getTailscaleDetails,
  getTailscalePeers,
  getTailscaleStatus,
  setTailscaleServe,
  TailscaleServeError,
  UnavailableError,
  LogSourceUnavailableError,
  REAL_HOST,
  ServiceError,
  DockerError,
  CommandError,
  DiskError,
  type DiskManager,
  type DockerApi,
  type HostPaths,
  type InternetProbeResult,
  type LogSource,
  type ServiceManager,
} from "@everyos/system";
import type { AgentMode } from "./config.ts";
import { dockerReadOnly, POLICY_REASONS } from "./policy.ts";
import type { ManagedAppManager } from "./managed-apps.ts";
import type { AppDataBackups } from "./app-data-backup.ts";
import type { DockerBackups } from "./docker-backups.ts";
import type { LinuxBackups } from "./linux-backups.ts";
import type { LinuxIdentities } from "./linux-identities.ts";
import type { TerminalManager } from "./terminal.ts";
import type { DiskUtility } from "./disk-utility.ts";

export interface HandlerDependencies {
  diskUtility?: DiskUtility;
  networkSharing?: NetworkSharing;
  linuxBackups?: LinuxBackups;
  mode: AgentMode;
  version: string;
  startedAt: number;
  services: ServiceManager;
  logs: LogSource;
  isProtected: (unit: string) => boolean;
  internet: () => Promise<InternetProbeResult>;
  docker: DockerApi;
  /** Containers that may only be started (agent.yaml `protectedContainers`). */
  isProtectedContainer: (name: string) => boolean;
  paths?: HostPaths;
  now?: () => number;
  collect?: () => Promise<SystemInfo>;
  inspectProcess?: typeof collectProcessDetail;
  tailscaleSockets?: readonly string[];
  remoteAccessSimulate?: boolean;
  /** Concurrent `journalctl --follow` processes across all connections. */
  maxLogFollows?: number;
  apps?: ManagedAppManager;
  /** App data backups (needs managed applications). */
  appData?: AppDataBackups;
  volumeBackups?: DockerBackups;
  /** Package updates (the development simulator in e2e runs). */
  apt?: AptManager;
  /** Installed APT, Snap and Flatpak software (the simulator in e2e runs). */
  software?: SoftwareManagerApi;
  /** Running-program observations for the host software manager. */
  softwareUsage?: UsageSource;
  /** Browser terminals; disabled when absent. */
  terminal?: TerminalManager;
  identities?: LinuxIdentities;
  /** Disks EveryOS may mount (simulated in development). */
  disks?: DiskManager;
}

/** Host information changes rarely; cache it briefly to bound filesystem reads. */
const SYSTEM_INFO_TTL_MS = 10_000;
const STORAGE_TTL_MS = 5_000;
/** smartctl wakes NVMe drives and is comparatively slow. */
const HARDWARE_TTL_MS = 30_000;
const PROCESSES_TTL_MS = 2_000;

/**
 * Caches an expensive collection for `ttlMs` and coalesces concurrent callers
 * into a single run. Failures are not cached.
 */
function cached<T>(
  ttlMs: number,
  now: () => number,
  load: () => Promise<T>,
): (() => Promise<T>) & { invalidate(): void } {
  let value: { data: T; at: number } | null = null;
  let inflight: Promise<T> | null = null;
  const get = async () => {
    if (value && now() - value.at < ttlMs) return value.data;
    inflight ??= load()
      .then((data) => {
        value = { data, at: now() };
        return data;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
  return Object.assign(get, {
    invalidate: () => {
      value = null;
    },
  });
}

/** Translates collector errors into protocol errors with safe messages. */
function toOperationError(error: unknown): never {
  if (error instanceof OperationError) throw error;
  if (error instanceof SoftwareError) {
    switch (error.kind) {
      case "conflict":
        throw new OperationError("conflict", error.message);
      case "blocked":
        throw new OperationError("policy_denied", error.message);
      case "invalid":
        throw new OperationError("invalid_params", error.message);
      case "failed":
        throw new OperationError("failed", error.message);
    }
  }
  // "<reason>: …" lets the API show the capability reason instead of a generic error.
  if (error instanceof UnavailableError)
    throw new OperationError("unsupported", `${error.reason}: ${error.message}`);
  if (error instanceof ServiceError) {
    switch (error.kind) {
      case "unavailable":
        throw new OperationError("unsupported", "systemd is not available on this host");
      case "not-found":
        throw new OperationError("not_found", "Unit not found");
      case "invalid":
        throw new OperationError("invalid_params", "Invalid unit name");
      case "failed":
        throw new OperationError("failed", error.message);
      case "conflict":
        throw new OperationError("conflict", error.message);
    }
  }
  if (error instanceof DockerError) {
    switch (error.kind) {
      case "unavailable":
        throw new OperationError("unsupported", "Docker is not available on this host");
      case "permission-denied":
        throw new OperationError("unsupported", "The agent has no permission to use Docker");
      case "unsupported":
        throw new OperationError("unsupported", error.message);
      case "not-found":
        throw new OperationError("not_found", error.message);
      case "conflict":
        throw new OperationError("conflict", error.message);
      case "invalid":
        throw new OperationError("invalid_params", error.message);
      case "timeout":
        throw new OperationError("timeout", "Docker did not respond in time");
      case "too-large":
      case "failed":
        throw new OperationError("failed", error.message);
    }
  }
  if (error instanceof DiskError) {
    // "<refusal>: …" lets the API name the reason (system disk, in use, …).
    if (error.kind === "unavailable") throw new OperationError("unsupported", error.message);
    if (error.kind === "not-found") throw new OperationError("not_found", error.message);
    throw new OperationError("conflict", `${error.kind}: ${error.message}`);
  }
  if (error instanceof LogSourceUnavailableError) {
    throw new OperationError("unsupported", "journald is not available on this host");
  }
  throw error;
}

export function createHandlers(deps: HandlerDependencies): OperationHandlers {
  const now = deps.now ?? Date.now;
  const paths = deps.paths ?? REAL_HOST;
  const maxFollows = deps.maxLogFollows ?? 8;
  let follows = 0;
  let dockerLogStreams = 0;
  const docker = deps.docker;
  const volumeBackups = deps.volumeBackups;

  const systemInfo = cached(
    SYSTEM_INFO_TTL_MS,
    now,
    deps.collect ?? (() => collectSystemInfo({ paths })),
  );
  const storage = cached(STORAGE_TTL_MS, now, () =>
    collectStorage({ paths, disks: () => disks().list() }),
  );
  const hardware = cached(HARDWARE_TTL_MS, now, async () =>
    collectHardware({ paths, isRaspberryPi: (await systemInfo()).hardware.isRaspberryPi }),
  );
  const bootMarker = deps.services.source === "host" ? createBootMarker(paths) : null;
  const rebootStatus = cached(5_000, now, () => collectRebootStatus({ paths }));
  /** Listening sockets change rarely and scanning /proc/<pid>/fd costs a little. */
  const sockets = cached(30_000, now, () => collectSockets({ paths }));
  /** apt reads large package lists; its data only changes when the lists are refreshed. */
  const apt = deps.apt ?? createAptManager();
  const aptUpdates = cached(30 * 60_000, now, () => apt.updates());
  const software =
    deps.software ??
    createSoftwareManager({
      paths,
      now,
      aptUpdates,
      ...(deps.softwareUsage ? { usage: deps.softwareUsage } : {}),
    });
  const processesBy = {
    cpu: cached(PROCESSES_TTL_MS, now, () => collectProcesses({ paths, sort: "cpu", limit: 500 })),
    memory: cached(PROCESSES_TTL_MS, now, () =>
      collectProcesses({ paths, sort: "memory", limit: 500 }),
    ),
  };

  const appData = () => {
    if (!deps.appData)
      throw new OperationError("unsupported", "Managed applications are not configured");
    return deps.appData;
  };

  const utility = () => {
    if (!deps.diskUtility) throw new OperationError("unsupported", "Disk utility is unavailable");
    return deps.diskUtility;
  };
  const disks = () => {
    if (!deps.disks) throw new OperationError("unsupported", "Disk management is not available");
    return deps.disks;
  };
  const identityChange = <T>(
    userId: string,
    context: OperationContext,
    run: (before?: () => Promise<void>) => Promise<T>,
  ) => {
    const network = deps.networkSharing;
    return network
      ? network.exclusive(() => run(() => network.cleanupOwner(userId, context)))
      : run();
  };
  const identities = () => {
    if (!deps.identities)
      throw new OperationError(
        "unsupported",
        "Linux account linking requires a production Linux installation",
      );
    return deps.identities;
  };
  const filesDisabled = () => {
    throw new OperationError("unsupported", "Account files require a linked Linux account");
  };
  return {
    ...(deps.networkSharing
      ? networkSharingHandlers(deps.networkSharing)
      : {
          "sharing.status": filesDisabled,
          "sharing.mount.apply": filesDisabled,
          "sharing.mount.control": filesDisabled,
          "sharing.mount.access": filesDisabled,
          "sharing.mount.remove": filesDisabled,
          "sharing.export.apply": filesDisabled,
          "sharing.export.remove": filesDisabled,
          "sharing.service": filesDisabled,
          "sharing.install": filesDisabled,
          "sharing.smb.account": filesDisabled,
          "sharing.discover": filesDisabled,
        }),
    ...createRemoteAccessHandlers({
      apt,
      simulate: deps.mode === "development" && deps.remoteAccessSimulate === true,
      ...(deps.tailscaleSockets ? { tailscaleSockets: deps.tailscaleSockets } : {}),
    }),
    "ai.discover": () => {
      if (deps.mode === "development") return { source: "simulated", discoveries: [] };
      return filesDisabled();
    },
    "ai.snapshot": filesDisabled,
    "files.roots": filesDisabled,
    "files.directory": filesDisabled,
    "files.share.inspect": filesDisabled,
    "files.list": filesDisabled,
    "files.properties": filesDisabled,
    "files.search": filesDisabled,
    "files.text": filesDisabled,
    "files.text.write": filesDisabled,
    "files.mkdir": filesDisabled,
    "files.rename": filesDisabled,
    "files.copy": filesDisabled,
    "files.move": filesDisabled,
    "files.delete": filesDisabled,
    "files.archive.discard": filesDisabled,
    "files.trash": filesDisabled,
    "files.trash.restore": filesDisabled,
    "files.trash.delete": filesDisabled,
    "files.download.open": filesDisabled,
    "files.download.read": filesDisabled,
    "files.download.close": filesDisabled,
    "files.upload.open": filesDisabled,
    "files.upload.write": filesDisabled,
    "files.upload.close": filesDisabled,
    "identity.accounts": () => identities().accounts(),
    "identity.bindings": () => identities().bindings(),
    "identity.bind": ({ userId, account, linuxPassword }, context) =>
      identityChange(userId, context, (before) =>
        identities().bind(userId, account, linuxPassword, before),
      ),
    "identity.unbind": async ({ userId }, context) => {
      await identityChange(userId, context, (before) => identities().unbind(userId, before));
      return null;
    },
    "identity.status": (_params, { actor }) => identities().status(actor),
    "identity.unlock": ({ linuxPassword, duration }, { actor }) =>
      identities().unlock(actor, linuxPassword, duration),
    "identity.lock": ({ scope }, { actor }) => {
      identities().lock(actor, scope);
      return null;
    },
    "release.status": () => new SelfUpdateManager(deps.mode).status(),
    "release.check": () => new SelfUpdateManager(deps.mode).status(true),
    "release.beta.set": ({ enabled }) => new SelfUpdateManager(deps.mode).setBeta(enabled),
    "release.install": (params, context) => {
      if (context.actor.kind !== "user")
        throw new OperationError("policy_denied", "Administrator required");
      return new SelfUpdateManager(deps.mode).install(params, {
        userId: context.actor.userId,
        username: context.actor.username,
      });
    },
    "apps.inspect": ({ id }) => {
      if (!deps.apps)
        throw new OperationError("unsupported", "Managed applications are not configured");
      return deps.apps.inspect(id);
    },
    "apps.defaults": (_params, { actor }) => {
      if (deps.mode === "development")
        return { source: "simulated", uid: 1000, gid: 1000, timezone: "Etc/UTC" };
      const account = identities().resolve(actor);
      return {
        source: "host",
        uid: account.uid,
        gid: account.gid,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    },
    "apps.run": (params, context) => {
      if (!deps.apps)
        throw new OperationError("unsupported", "Managed applications are not configured");
      return deps.apps.run(params, context);
    },
    "agent.ping": () => ({
      pong: true,
      agentVersion: deps.version,
      uptimeSeconds: Math.round((now() - deps.startedAt) / 1000),
      mode: deps.mode,
    }),

    "system.info": async () => {
      const info = await systemInfo();
      // Development simulators stand in for missing backends; say so instead of "unavailable".
      const simulated = {
        systemd: deps.services.source === "simulated",
        journald: deps.logs.source === "simulated",
        docker: docker.source === "simulated",
      } as const;
      if (!Object.values(simulated).some(Boolean)) return info;
      const capabilities = { ...info.capabilities };
      for (const [id, on] of Object.entries(simulated))
        if (on) capabilities[id as keyof typeof simulated] = { available: true, simulated: true };
      return { ...info, capabilities };
    },

    "metrics.sample": () => collectMetrics({ paths, now }),

    "storage.usage": () => storage(),

    "hardware.status": () => hardware(),
    "power.status": cached(10_000, now, () => collectPower({ paths, now })),
    "disks.list": (_params, { signal }) => disks().list(signal).catch(toOperationError),
    "disks.utility.inspect": (params, { actor }) => utility().inspect(actor, params.targetId),
    "disks.utility.plan": (params, { actor }) => utility().plan(params, actor),
    "disks.utility.preview": ({ id }, { actor }) => utility().preview(id, actor),
    "disks.utility.start": (params, { actor }) => {
      const account =
        actor.kind === "user" && deps.identities ? deps.identities.resolve(actor) : null;
      return utility().start(
        params,
        actor,
        account ? { uid: account.uid, gid: account.gid } : null,
      );
    },
    "disks.utility.job": ({ id }, { actor }) => utility().job(id, actor),
    "disks.utility.cancel": ({ id }, { actor }) => utility().cancel(id, actor),
    "disks.mount": async ({ uuid, persistent }, { actor, signal, logger }) => {
      // FAT, exFAT and NTFS files belong to the mounting administrator's Linux account.
      const account =
        actor.kind === "user" && deps.identities && disks().source === "host"
          ? deps.identities.resolve(actor)
          : null;
      const owner = account ? { uid: account.uid, gid: account.gid } : null;
      const run = () => disks().mount(uuid, persistent, owner, signal);
      const result = await (
        deps.diskUtility ? deps.diskUtility.mountControl(uuid, "mount", run) : run()
      ).catch(toOperationError);
      logger.info("Disk mounted", { uuid, persistent, source: result.source });
      return result;
    },
    "disks.unmount": async ({ uuid }, { signal, logger }) => {
      const run = () => disks().unmount(uuid, signal);
      const result = await (
        deps.diskUtility ? deps.diskUtility.mountControl(uuid, "unmount", run) : run()
      ).catch(toOperationError);
      logger.info("Disk unmounted", { uuid, source: result.source });
      return result;
    },
    "power.reboot.status": async () =>
      bootMarker === null
        ? { source: "simulated", required: false, reasons: [], packages: [], kernel: null }
        : { ...(await rebootStatus()), bootMarker: await bootMarker },
    "power.control": async ({ action }, { logger }) => {
      await deps.services.power(action, POWER_DELAY_SECONDS).catch(toOperationError);
      logger.info("Power action scheduled", { action, source: deps.services.source });
      return {
        source: deps.services.source,
        action,
        at: now() + POWER_DELAY_SECONDS * 1000,
        ...(bootMarker && { bootMarker: await bootMarker }),
      };
    },

    "network.status": () => collectNetwork({ paths, internet: deps.internet }),

    "tailscale.status": () => getTailscaleStatus(deps.tailscaleSockets),
    "tailscale.details": () => getTailscaleDetails(deps.tailscaleSockets),
    "tailscale.serve": async ({ enabled, port }, { logger }) => {
      try {
        const result = await setTailscaleServe({ enabled, port }, deps.tailscaleSockets);
        logger.info("Tailscale Serve changed", { enabled, url: result.url });
        return result;
      } catch (error) {
        // "<reason>: …" lets the API explain the refusal.
        if (error instanceof TailscaleServeError)
          throw new OperationError("conflict", `${error.reason}: ${error.message}`);
        throw error;
      }
    },
    "tailscale.peers": () => getTailscalePeers(deps.tailscaleSockets),

    "processes.list": async ({ sort, limit }, { actor }) => {
      const list = await processesBy[sort]();
      // Command lines can contain credentials passed as arguments; only
      // actors allowed to manage the system see them.
      const showCommands = actor.kind === "user" && roleHasPermission(actor.role, "system:manage");
      const processes = list.processes.slice(0, limit);
      const result: ProcessList = {
        ...list,
        processes: showCommands ? processes : processes.map((p) => ({ ...p, command: p.name })),
      };
      return result;
    },

    "processes.get": async ({ pid, startedAt }, { actor }) => {
      const detail = await (deps.inspectProcess ?? collectProcessDetail)(pid, { paths, now });
      if (!detail || (startedAt !== undefined && detail.startedAt !== startedAt))
        throw new OperationError("not_found", "Process exited or its PID was reused");
      const privileged = actor.kind === "user" && roleHasPermission(actor.role, "system:manage");
      return privileged
        ? detail
        : { ...detail, command: detail.name, executable: null, workingDirectory: null };
    },

    "services.list": (_params, { signal }) =>
      deps.services.list(deps.isProtected, signal).catch(toOperationError),

    "services.get": ({ unit }, { signal }) =>
      deps.services.get(unit, deps.isProtected, signal).catch(toOperationError),

    "services.control": async ({ unit, action }, { signal, logger }) => {
      try {
        await deps.services.control(unit, action, signal);
      } catch (error) {
        toOperationError(error);
      }
      logger.info("Service action submitted", { unit, action, source: deps.services.source });
      return { accepted: true };
    },

    "logs.query": (query, { signal }) => deps.logs.query(query, signal).catch(toOperationError),

    "logs.follow": async function* (filter, { signal }) {
      if (follows >= maxFollows) throw new OperationError("busy", "Too many live log streams");
      follows += 1;
      try {
        for await (const entry of deps.logs.follow(filter, signal)) yield entry;
      } catch (error) {
        if (!signal.aborted) toOperationError(error);
      } finally {
        follows -= 1;
      }
    },

    "docker.status": () => docker.status(),

    "docker.containers.list": async () => ({
      source: docker.source,
      containers: await docker.listContainers().catch(toOperationError),
    }),

    "docker.containers.get": ({ id }, { actor }) =>
      docker
        .inspectContainer(id, {
          // Commands can carry credentials as arguments, like process command lines.
          showCommand: actor.kind === "user" && roleHasPermission(actor.role, "docker:manage"),
        })
        .catch(toOperationError),

    "docker.containers.stats": async () => {
      const running = (await docker.listContainers().catch(toOperationError))
        .filter((container) => container.state === "running")
        .map((container) => container.id);
      return {
        source: docker.source,
        samples: await docker.stats(running).catch(toOperationError),
      };
    },

    "docker.containers.control": async ({ id, action }, { logger }) => {
      const container = (await docker.listContainers().catch(toOperationError)).find(
        (candidate) => candidate.id === id || candidate.id.startsWith(id),
      );
      if (!container) throw new OperationError("not_found", "Container not found");
      if (
        action !== "start" &&
        (container.protected || deps.isProtectedContainer(container.name))
      ) {
        throw new OperationError(
          "policy_denied",
          `${POLICY_REASONS.protectedContainer}: ${container.name} is protected; "${action}" is not allowed from EveryOS`,
        );
      }
      const control = () => docker.controlContainer(container.id, action).catch(toOperationError);
      await (deps.apps ? deps.apps.withProjectLock(container.project, control) : control());
      logger.info("Container action submitted", {
        container: container.name,
        action,
        source: docker.source,
      });
      return { accepted: true };
    },

    "docker.containers.logs": async function* ({ id, tail, follow, since }, { signal }) {
      if (dockerLogStreams >= maxFollows)
        throw new OperationError("busy", "Too many live log streams");
      dockerLogStreams += 1;
      try {
        for await (const line of docker.logs(id, { tail, follow, since }, signal)) yield line;
      } catch (error) {
        if (!signal.aborted) toOperationError(error);
      } finally {
        dockerLogStreams -= 1;
      }
    },

    "docker.images.list": async () => ({
      source: docker.source,
      images: await docker.listImages().catch(toOperationError),
    }),

    "docker.images.remove": async ({ id }, { logger }) => {
      await docker.removeImage(id).catch(toOperationError);
      logger.info("Image removed", { image: id });
      return { removed: true };
    },

    "docker.backups.list": async () => {
      if (!volumeBackups) throw new OperationError("unsupported", "Volume backups unavailable");
      return {
        ...(await volumeBackups.list()),
        readOnly: dockerReadOnly(deps.mode, docker.source),
      };
    },
    "docker.backups.run": async (params, { signal, logger }) => {
      if (!volumeBackups) throw new OperationError("unsupported", "Volume backups unavailable");
      if (params.action === "create" && params.pause?.length)
        logger.info("Pausing containers for a volume backup", {
          volume: params.name,
          containers: params.pause,
        });
      return volumeBackups.run(params, signal);
    },
    "docker.backups.cancel": () => Promise.resolve({ cancelled: volumeBackups?.cancel() ?? false }),
    "docker.volumes.list": async () => ({
      source: docker.source,
      volumes: await docker.listVolumes().catch(toOperationError),
    }),

    "docker.volumes.remove": async ({ name }, { logger }) => {
      await docker.removeVolume(name).catch(toOperationError);
      logger.info("Volume removed", { volume: name });
      return { removed: true };
    },

    "docker.networks.list": async () => ({
      source: docker.source,
      networks: await docker.listNetworks().catch(toOperationError),
    }),

    "docker.networks.remove": async ({ id }, { logger }) => {
      await docker.removeNetwork(id).catch(toOperationError);
      logger.info("Network removed", { network: id });
      return { removed: true };
    },

    "docker.compose.projects": async () => ({
      source: docker.source,
      projects: await docker.listProjects().catch(toOperationError),
    }),

    "docker.compose.check": ({ project }) => docker.checkProject(project).catch(toOperationError),

    "docker.compose.run": async (
      { project, workingDir, configFiles, action },
      { signal, logger },
    ) => {
      // `up` can recreate services too; only `start` is safe for protected containers.
      if (action !== "start") {
        const protectedContainer = (await docker.listContainers().catch(toOperationError)).find(
          (container) =>
            container.project === project &&
            (container.protected || deps.isProtectedContainer(container.name)),
        );
        if (protectedContainer) {
          throw new OperationError(
            "policy_denied",
            `${POLICY_REASONS.protectedContainer}: ${protectedContainer.name} is protected; Compose "${action}" is not allowed from EveryOS`,
          );
        }
      }
      const run = () =>
        docker.runCompose(project, workingDir, configFiles, action, signal).catch(toOperationError);
      const result = await (deps.apps ? deps.apps.withProjectLock(project, run) : run());
      logger.info("Compose action finished", { project, action, ok: result.ok });
      return result;
    },

    "network.sockets": () => sockets().catch(toOperationError),

    "apt.updates": () => aptUpdates().catch(toOperationError),

    "services.timers": (_params, { signal }) =>
      deps.services.timers(signal).catch(toOperationError),

    "apps.postgres.stats": ({ container, user, database }, { signal }) =>
      docker.postgresStats(container, user, database, signal).catch(toOperationError),

    "apt.package": ({ name }) => apt.package(name).catch(toOperationError),

    "software.inventory": ({ scope }) => software.inventory(scope).catch(toOperationError),

    "software.historyMetadata": async (params, { signal }) => {
      const source = params.manager === "apt" ? apt.source : software.source;
      if (source === "simulated")
        return params.source === "simulated" && params.kind === "notes" && params.version
          ? `${params.id} (${params.version})\n\n• Simulated package update for local testing.`
          : null;
      if (params.source === "simulated") return null;
      return packageHistoryMetadata(params, paths, signal);
    },

    "software.plan": (request) => software.plan(request).catch(toOperationError),

    "software.check": (_params, { signal }) =>
      software.check(signal).catch((error: unknown) => {
        if (error instanceof CommandError)
          throw new OperationError(error.kind === "timeout" ? "timeout" : "failed", error.message);
        toOperationError(error);
      }),

    "software.apply": async function* (params, { signal }) {
      try {
        for await (const event of software.apply(params, signal))
          yield event.type === "done" ? { ...event, source: software.source } : event;
      } catch (error) {
        if (signal.aborted) return;
        const reason = error instanceof SoftwareError || error instanceof CommandError;
        if (reason)
          yield { type: "line", text: `Error: ${(error as Error).message}`.slice(0, 2000) };
        if (error instanceof CommandError)
          throw new OperationError(error.kind === "timeout" ? "timeout" : "failed", error.message);
        toOperationError(error);
      } finally {
        aptUpdates.invalidate();
      }
    },

    "apt.refresh": async (_params, { signal }) => {
      const result = await apt.refresh(signal).catch((error: unknown) => {
        if (error instanceof CommandError)
          throw new OperationError(error.kind === "timeout" ? "timeout" : "failed", error.message);
        toOperationError(error);
      });
      aptUpdates.invalidate();
      return { source: apt.source, ...result, output: result.output.slice(-64 * 1024) };
    },

    "apt.upgrade": async function* ({ packages }, { signal }) {
      try {
        for await (const event of apt.upgrade(packages, signal))
          yield event.type === "done" ? { ...event, source: apt.source } : event;
      } catch (error) {
        if (error instanceof CommandError && !signal.aborted) {
          yield { type: "line", text: `Error: ${error.message}`.slice(0, 2000) };
          throw new OperationError(error.kind === "timeout" ? "timeout" : "failed", error.message);
        }
        if (!signal.aborted) toOperationError(error);
      } finally {
        aptUpdates.invalidate();
      }
    },

    "terminal.status": (_params, { actor }) =>
      deps.terminal?.status(actor) ?? { enabled: false, reason: "not-configured" },

    "terminal.open": (params, { actor, signal }) => {
      if (!deps.terminal)
        throw new OperationError("unsupported", "not-configured: terminal is disabled");
      return deps.terminal.open(params, actor, signal);
    },

    "terminal.input": ({ sessionId, data }, { actor }) => {
      if (!deps.terminal) throw new OperationError("not_found", "No such terminal session");
      deps.terminal.input(sessionId, data, actor);
      return { accepted: true as const };
    },

    "terminal.resize": ({ sessionId, cols, rows }, { actor }) => {
      if (!deps.terminal) throw new OperationError("not_found", "No such terminal session");
      deps.terminal.resize(sessionId, cols, rows, actor);
      return { accepted: true as const };
    },

    "terminal.close": ({ sessionId }) => ({ closed: deps.terminal?.close(sessionId) ?? false }),

    "backups.linux.install": async function* (_params, { signal }) {
      if (!deps.linuxBackups)
        throw new OperationError("unsupported", "Linux backups are unavailable");
      yield* installLinuxBackupEngine(apt, deps.linuxBackups, signal);
    },
    "backups.linux.status": () =>
      deps.linuxBackups
        ? deps.linuxBackups.status()
        : Promise.reject(new OperationError("unsupported", "Linux backups are unavailable")),
    "backups.linux.preview": (params) =>
      deps.linuxBackups
        ? deps.linuxBackups.preview(params)
        : Promise.reject(new OperationError("unsupported", "Linux backups are unavailable")),
    "backups.linux.start": (params) =>
      deps.linuxBackups
        ? deps.linuxBackups.start(params)
        : Promise.reject(new OperationError("unsupported", "Linux backups are unavailable")),
    "backups.linux.job": ({ id }) => {
      if (!deps.linuxBackups)
        throw new OperationError("unsupported", "Linux backups are unavailable");
      return deps.linuxBackups.job(id);
    },
    "backups.linux.cancel": ({ id }) => {
      if (!deps.linuxBackups)
        throw new OperationError("unsupported", "Linux backups are unavailable");
      return deps.linuxBackups.cancel(id);
    },
    "backups.linux.archives": ({ spec }, context) =>
      deps.linuxBackups
        ? deps.linuxBackups.archives(spec, context.signal)
        : Promise.reject(new OperationError("unsupported", "Linux backups are unavailable")),
    "backups.appdata.export.begin": (params, context) => appData().beginExport(params, context),
    "backups.appdata.export.read": (params, context) => appData().readExport(params, context),
    "backups.appdata.export.abort": (params, context) => appData().abortExport(params, context),
    "backups.appdata.import.begin": (params, context) => appData().begin(params, context),
    "backups.appdata.import.chunk": (params, context) => appData().chunk(params, context),
    "backups.appdata.import.commit": (params, context) => appData().commit(params, context),
    "backups.appdata.import.abort": (params, context) => appData().abort(params, context),

    "disks.watch": async function* (_params, { signal }) {
      try {
        for await (const tick of disks().watch(signal)) yield tick;
      } catch (error) {
        if (!signal.aborted) toOperationError(error);
      }
    },
    "docker.events": async function* (_params, { signal }) {
      try {
        for await (const event of docker.events(signal)) yield event;
      } catch (error) {
        if (!signal.aborted) toOperationError(error);
      }
    },
  };
}
