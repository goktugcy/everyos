import { createHash } from "node:crypto";
import { lstat, readFile, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { release } from "node:os";
import type {
  AptUpdates,
  FileAccessTracking,
  InstalledSoftware,
  SoftwareApplyEvent,
  SoftwareCheckResult,
  SoftwareInventory,
  SoftwareManagerStatus,
  UpdatePackageChange,
  SoftwarePlan,
  SoftwarePlanRequest,
  SoftwareScope,
  SoftwareUsageSource,
} from "@everyos/shared";
import { APT_ENV, APT_LOCKED, auditPackageDatabase } from "../apt/manager.ts";
import { assertPackageMutationSafe } from "../apt/safety.ts";
import { CommandError, findExecutable, runCapture, runCommand } from "../exec.ts";
import { mapLimit } from "../fs-utils.ts";
import { hostPath, REAL_HOST, type HostPaths } from "../host-paths.ts";
import { UnavailableError } from "../unavailable.ts";
import {
  aptProtection,
  aptWarnings,
  isAptApplication,
  nameWarnings,
  snapProtection,
  type AptRules,
} from "./classify.ts";
import {
  DPKG_QUERY_FORMAT,
  fileAccessTracking,
  isAutoInstalled,
  isProgramPath,
  parseAptSimulation,
  parseDependsNames,
  parseDpkgPackages,
  parseExtendedStates,
  parseFlatpakList,
  parseFlatpakUpdates,
  parseSnapList,
  parseSnapRefreshList,
  parseUnitActivity,
  serviceUnitOf,
  type AptSimulation,
  type DpkgPackage,
  type FlatpakPackage,
  type SnapPackage,
} from "./parse.ts";
import { streamCommand } from "./run.ts";
import type { UsageSnapshot, UsageSource } from "./usage.ts";

export type SoftwareErrorKind = "conflict" | "blocked" | "invalid" | "failed";

/** A refusal with a stable reason code (e.g. `SOFTWARE_PLAN_CHANGED`). */
export class SoftwareError extends Error {
  readonly kind: SoftwareErrorKind;
  constructor(kind: SoftwareErrorKind, message: string) {
    super(message);
    this.name = "SoftwareError";
    this.kind = kind;
  }
}

export type SoftwareApplyParams =
  | { action: "remove"; request: SoftwarePlanRequest; digest: string }
  | { action: "upgrade"; upgrade: { manager: "snap" | "flatpak"; ids: string[] } };

/** Installed software for the update manager (docs/updates.md, "Installed software"). */
export interface SoftwareManagerApi {
  readonly source: "host" | "simulated";
  inventory(scope: SoftwareScope): Promise<SoftwareInventory>;
  plan(request: SoftwarePlanRequest): Promise<SoftwarePlan>;
  /** Asks Snap and Flatpak for available updates. */
  check(signal: AbortSignal): Promise<SoftwareCheckResult>;
  apply(params: SoftwareApplyParams, signal: AbortSignal): AsyncGenerator<SoftwareApplyEvent>;
}

export interface SoftwareManagerOptions {
  paths?: HostPaths;
  now?: () => number;
  /** Release of the running kernel (`uname -r`). */
  kernel?: string;
  usage?: UsageSource;
  /** Upgradable APT packages, shared with the update manager's cache. */
  aptUpdates?: () => Promise<AptUpdates>;
  /** GET from snapd's REST API (tests replace it). */
  snapd?: (path: string) => Promise<unknown>;
}

/** Access within this long after installation is the installation itself (maintainer scripts). */
export const INSTALL_MARGIN_MS = 10 * 60_000;
const INVENTORY_TTL_MS = 60_000;
const APT_OPTIONS = [
  "-y",
  "-o",
  "Dpkg::Options::=--force-confdef",
  "-o",
  "Dpkg::Options::=--force-confold",
  "-o",
  "Dpkg::Use-Pty=0",
];
const SNAP_BUSY = /has ".*" change in progress|another change in progress/i;
const SNAPD_SOCKET = "/run/snapd.socket";
const NO_USAGE: UsageSnapshot = { observedSince: null, lastSeen: new Map(), running: new Set() };

/** Canonical digest of what a plan would do; any change in the outcome changes it. */
export function planDigest(plan: Omit<SoftwarePlan, "digest" | "source">): string {
  const request =
    plan.request.kind === "remove"
      ? { ...plan.request, ids: [...plan.request.ids].sort() }
      : plan.request;
  return createHash("sha256")
    .update(
      JSON.stringify([
        request,
        plan.packages.map((entry) => [entry.id, entry.version, entry.reason]),
        plan.blocked.map((entry) => [entry.id, entry.reason]),
      ]),
    )
    .digest("hex");
}

interface DpkgState {
  packages: DpkgPackage[];
  native: string;
  auto: Map<string, Set<string>>;
  rules: AptRules;
  find(id: string): DpkgPackage | undefined;
}

interface PackageFiles {
  changedAt: number | null;
  programs: string[];
  services: string[];
}

interface UsageEvidence {
  usedAt?: number;
  usedBy?: SoftwareUsageSource;
  running?: true;
}

/** Most recent of several pieces of evidence; a running program counts as used now. */
export function combineUsage(
  now: number,
  evidence: { at: number | null; by: SoftwareUsageSource; running?: boolean }[],
): UsageEvidence {
  const running = evidence.find((item) => item.running);
  if (running) return { usedAt: now, usedBy: running.by, running: true };
  let best: { at: number; by: SoftwareUsageSource } | null = null;
  for (const item of evidence)
    if (item.at !== null && item.at > 0 && (!best || item.at > best.at))
      best = { at: Math.min(item.at, now), by: item.by };
  return best ? { usedAt: Math.round(best.at), usedBy: best.by } : {};
}

/** APT removal plan from a simulation, classified with EveryOS's rules. */
export function aptPlan(input: {
  request: SoftwarePlanRequest;
  simulation: AptSimulation;
  find: (id: string) => DpkgPackage | undefined;
  rules: AptRules;
  running: (pkg: DpkgPackage) => boolean;
  source: "host" | "simulated";
}): SoftwarePlan {
  const { request, simulation } = input;
  const selected = new Set(
    request.kind === "remove"
      ? request.ids.map((id) => input.find(id)?.id ?? id)
      : ([] as string[]),
  );
  const packages: SoftwarePlan["packages"] = [];
  const blocked: SoftwarePlan["blocked"] = [];
  const warnings: SoftwarePlan["warnings"] = [];
  let freed = 0;
  for (const removed of simulation.removed) {
    const pkg = input.find(removed.id);
    const id = pkg?.id ?? removed.id;
    packages.push({
      id,
      version: removed.version ?? pkg?.version ?? null,
      size: pkg?.size ?? null,
      reason:
        request.kind === "autoremove" ? "unused" : selected.has(id) ? "selected" : "dependent",
    });
    freed += pkg?.size ?? 0;
    const protection = pkg ? aptProtection(pkg, input.rules) : id === "everyos" ? "everyos" : null;
    if (protection) blocked.push({ id, reason: protection });
    for (const reason of pkg ? aptWarnings(pkg) : nameWarnings(id)) warnings.push({ id, reason });
    if (pkg && input.running(pkg)) warnings.push({ id, reason: "running" });
  }
  for (const id of simulation.installed) blocked.push({ id, reason: "installs-packages" });
  if (packages.length === 0) blocked.push({ id: "apt", reason: "nothing-to-remove" });
  const plan = { request, packages, freedBytes: freed, blocked, warnings };
  return { source: input.source, ...plan, digest: planDigest(plan) };
}

/** Reads, plans and changes APT, Snap and Flatpak packages on the real host. */
export class HostSoftwareManager implements SoftwareManagerApi {
  readonly source = "host" as const;
  readonly #paths: HostPaths;
  readonly #now: () => number;
  readonly #kernel: string;
  readonly #usage: UsageSource | null;
  readonly #aptUpdates: (() => Promise<AptUpdates>) | null;
  readonly #snapd: (path: string) => Promise<unknown>;
  readonly #cache = new Map<
    SoftwareScope,
    { at: number; dpkg: number; value: Promise<SoftwareInventory> }
  >();
  #updates: Partial<Record<"snap" | "flatpak", { at: number; versions: Map<string, string> }>> = {};
  #applying = false;

  constructor(options: SoftwareManagerOptions = {}) {
    this.#paths = options.paths ?? REAL_HOST;
    this.#now = options.now ?? Date.now;
    this.#kernel = options.kernel ?? release();
    this.#usage = options.usage ?? null;
    this.#aptUpdates = options.aptUpdates ?? null;
    this.#snapd = options.snapd ?? ((path) => snapdGet(path));
  }

  async inventory(scope: SoftwareScope): Promise<SoftwareInventory> {
    // APT changes made elsewhere (the package updates, a terminal) show at once.
    const status = await stat(hostPath(this.#paths, "/var/lib/dpkg/status")).catch(() => null);
    const dpkg = status?.mtimeMs ?? 0;
    const cached = this.#cache.get(scope);
    if (cached && cached.dpkg === dpkg && this.#now() - cached.at < INVENTORY_TTL_MS)
      return cached.value;
    const value = this.#collect(scope);
    this.#cache.set(scope, { at: this.#now(), dpkg, value });
    value.catch(() => this.#cache.delete(scope));
    return value;
  }

  async plan(request: SoftwarePlanRequest): Promise<SoftwarePlan> {
    if (request.manager === "apt") return this.#aptPlan(request);
    if (request.kind !== "remove") throw new SoftwareError("invalid", "SOFTWARE_PLAN_INVALID");
    const usage = this.#usage?.snapshot() ?? NO_USAGE;
    const packages: SoftwarePlan["packages"] = [];
    const blocked: SoftwarePlan["blocked"] = [];
    const warnings: SoftwarePlan["warnings"] = [];
    if (request.manager === "snap") {
      const snaps = new Map((await this.#snaps()).map((snap) => [snap.name, snap]));
      for (const id of request.ids) {
        const snap = snaps.get(id);
        if (!snap) {
          blocked.push({ id, reason: "not-installed" });
          continue;
        }
        packages.push({ id, version: snap.version, size: snap.size, reason: "selected" });
        const protection = snapProtection(snap.name, snap.type);
        if (protection) blocked.push({ id, reason: protection });
        for (const reason of nameWarnings(id)) warnings.push({ id, reason });
        if (snap.activeServices > 0 || usage.running.has(`snap:${id}`))
          warnings.push({ id, reason: "running" });
      }
    } else {
      const installed = new Map(
        [...(await this.#flatpaks("app")), ...(await this.#flatpaks("runtime"))].map((entry) => [
          entry.ref,
          entry,
        ]),
      );
      for (const id of request.ids) {
        const entry = installed.get(id);
        if (!entry) {
          blocked.push({ id, reason: "not-installed" });
          continue;
        }
        packages.push({ id, version: entry.version || null, size: entry.size, reason: "selected" });
        if (id.startsWith("runtime/")) blocked.push({ id, reason: "flatpak-runtime" });
        if (usage.running.has(`flatpak:${entry.application}`))
          warnings.push({ id, reason: "running" });
      }
    }
    const freed = packages.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
    const plan = { request, packages, freedBytes: freed, blocked, warnings };
    return { source: this.source, ...plan, digest: planDigest(plan) };
  }

  async check(signal: AbortSignal): Promise<SoftwareCheckResult> {
    const managers: SoftwareCheckResult["managers"] = [];
    const snap = (await this.#snapAvailable()) ? await findExecutable("snap") : null;
    if (snap) {
      const result = await runCapture(snap, ["refresh", "--list"], {
        timeoutMs: 120_000,
        signal,
        maxOutputBytes: 256 * 1024,
      });
      const ok = result.exitCode === 0;
      const versions = parseSnapRefreshList(result.output);
      if (ok) this.#updates.snap = { at: this.#now(), versions };
      managers.push({ manager: "snap", ok, updates: ok ? versions.size : 0 });
    }
    const flatpak = await findExecutable("flatpak");
    if (flatpak) {
      const result = await runCapture(
        flatpak,
        ["remote-ls", "--system", "--updates", "--columns=ref,version"],
        { timeoutMs: 120_000, signal, maxOutputBytes: 512 * 1024 },
      );
      const ok = result.exitCode === 0;
      const versions = parseFlatpakUpdates(result.output);
      if (ok) this.#updates.flatpak = { at: this.#now(), versions };
      managers.push({ manager: "flatpak", ok, updates: ok ? versions.size : 0 });
    }
    this.#cache.clear();
    return { source: this.source, managers };
  }

  async *apply(
    params: SoftwareApplyParams,
    signal: AbortSignal,
  ): AsyncGenerator<SoftwareApplyEvent> {
    if (this.#applying) throw new SoftwareError("conflict", "SOFTWARE_BUSY");
    this.#applying = true;
    try {
      if (params.action === "remove") yield* this.#remove(params.request, params.digest, signal);
      else yield* this.#upgrade(params.upgrade.manager, params.upgrade.ids, signal);
    } finally {
      this.#applying = false;
      this.#cache.clear();
    }
  }

  async *#remove(
    request: SoftwarePlanRequest,
    digest: string,
    signal: AbortSignal,
  ): AsyncGenerator<SoftwareApplyEvent> {
    // Re-plan against the current state: confirm exactly what the administrator saw.
    const plan = await this.plan(request);
    if (plan.digest !== digest) throw new SoftwareError("conflict", "SOFTWARE_PLAN_CHANGED");
    if (plan.blocked.length) throw new SoftwareError("blocked", "SOFTWARE_REMOVAL_BLOCKED");
    const count = plan.packages.length;
    if (request.manager === "apt") {
      await assertPackageMutationSafe({ paths: this.#paths }).catch(() => {
        throw new SoftwareError("failed", "PACKAGE_ENVIRONMENT_UNSAFE");
      });
      await auditPackageDatabase(signal);
      const verb =
        request.kind === "autoremove"
          ? ["autoremove", ...(request.purge ? ["--purge"] : [])]
          : [request.purge ? "purge" : "remove", "--", ...request.ids];
      yield* this.#run(await tool("apt-get"), [...APT_OPTIONS, ...verb], count, signal, true, plan);
    } else if (request.manager === "snap" && request.kind === "remove") {
      const args = ["remove", ...(request.purge ? ["--purge"] : []), "--", ...request.ids];
      yield* this.#run(await tool("snap"), args, count, signal, false, plan);
    } else if (request.manager === "flatpak" && request.kind === "remove") {
      // User data under ~/.var/app stays: the request schema refuses purge for Flatpak.
      const args = ["uninstall", "--system", "-y", "--noninteractive", "--", ...request.ids];
      yield* this.#run(await tool("flatpak"), args, count, signal, false, plan);
    }
  }

  async *#upgrade(
    manager: "snap" | "flatpak",
    ids: string[],
    signal: AbortSignal,
  ): AsyncGenerator<SoftwareApplyEvent> {
    const installed = await this.#softwareVersions(manager);
    if (ids.some((id) => !installed.has(id)))
      throw new SoftwareError("invalid", "SOFTWARE_NOT_INSTALLED");
    const args =
      manager === "snap"
        ? ["refresh", "--", ...ids]
        : ["update", "--system", "-y", "--noninteractive", "--", ...ids];
    let ok = false;
    for await (const event of this.#run(await tool(manager), args, ids.length, signal, false)) {
      if (event.type === "line" || !event.ok) {
        yield event;
        continue;
      }
      ok = true;
      const updated = await this.#softwareVersions(manager).catch(() => null);
      if (!updated) {
        yield { ...event, changed: null };
        continue;
      }
      const changes: UpdatePackageChange[] = [];
      for (const id of ids) {
        const previous = installed.get(id);
        const entry = updated.get(id);
        if (!previous || !entry) continue;
        if (previous.revision === entry.revision && previous.version === entry.version) continue;
        changes.push({
          id,
          ...(entry.name ? { name: entry.name } : {}),
          kind: "upgraded",
          before: previous.version,
          after: entry.version,
        });
      }
      yield {
        ...event,
        changed: changes.length,
        changes: changes.slice(0, 2000),
      };
    }
    if (ok) {
      const versions = this.#updates[manager]?.versions;
      for (const id of ids) versions?.delete(manager === "snap" ? id : id.replace(/^\w+\//, ""));
    }
  }

  async #softwareVersions(manager: "snap" | "flatpak") {
    const versions = new Map<string, { version: string | null; revision: string; name?: string }>();
    if (manager === "snap") {
      for (const entry of await this.#snaps())
        versions.set(entry.name, { version: entry.version, revision: entry.revision ?? "" });
    } else {
      const groups = await Promise.all([this.#flatpaks("app"), this.#flatpaks("runtime")]);
      for (const entry of groups.flat())
        versions.set(entry.ref, {
          name: entry.name,
          version: entry.version || null,
          revision: entry.commit ?? "",
        });
    }
    return versions;
  }

  async *#run(
    file: string,
    args: string[],
    count: number,
    signal: AbortSignal,
    apt: boolean,
    removal?: SoftwarePlan,
  ): AsyncGenerator<SoftwareApplyEvent> {
    let busy = false;
    let exitCode: number | null = null;
    for await (const event of streamCommand(file, args, {
      signal,
      ...(apt ? { env: APT_ENV } : {}),
    })) {
      if (event.type === "exit") {
        exitCode = event.code;
        break;
      }
      if (APT_LOCKED.test(event.text) || SNAP_BUSY.test(event.text)) busy = true;
      yield { type: "line", text: event.text };
    }
    const ok = exitCode === 0;
    if (ok && apt) await auditPackageDatabase(signal);
    yield {
      type: "done",
      ok,
      exitCode,
      changed: ok ? count : null,
      busy,
      ...(ok && removal
        ? {
            changes: removal.packages.slice(0, 2000).map((entry) => ({
              id: entry.id,
              kind: "removed" as const,
              before: entry.version,
              after: null,
            })),
          }
        : {}),
    };
  }

  async #collect(scope: SoftwareScope): Promise<SoftwareInventory> {
    const now = this.#now();
    const usage = this.#usage?.snapshot() ?? NO_USAGE;
    const fileAccess = await this.#fileAccess();
    const managers: SoftwareManagerStatus[] = [];
    const entries: InstalledSoftware[] = [];
    let autoremovable: number | null = null;

    const dpkg = await this.#dpkg().catch((error: unknown) => {
      if (error instanceof UnavailableError) return null;
      throw error;
    });
    if (dpkg) {
      const updates = await this.#aptUpdates?.().catch(() => null);
      const candidates = new Map(updates?.packages.map((entry) => [entry.name, entry]) ?? []);
      const selected = dpkg.packages.filter((pkg) => {
        if (scope === "all") return true;
        return isAptApplication(
          pkg,
          isAutoInstalled(dpkg.auto, pkg),
          aptProtection(pkg, dpkg.rules),
        );
      });
      const files = await mapLimit(selected, 8, (pkg) => this.#packageFiles(pkg));
      const activity = await this.#unitActivity(files.flatMap((entry) => entry.services));
      const accesses = await mapLimit(files, 8, (entry) =>
        fileAccess === "disabled" || fileAccess === "unknown"
          ? Promise.resolve(null)
          : this.#lastAccess(entry.programs),
      );
      for (const [index, pkg] of selected.entries()) {
        const info = files[index]!;
        const automatic = isAutoInstalled(dpkg.auto, pkg);
        const protection = aptProtection(pkg, dpkg.rules);
        const keys = [`apt:${pkg.id}`, `apt:${pkg.name}:${pkg.arch}`, `apt:${pkg.name}`];
        const seen = Math.max(0, ...keys.map((key) => usage.lastSeen.get(key) ?? 0));
        const services = info.services.map((unit) => activity.get(unit)).filter(Boolean);
        const lastService = Math.max(0, ...services.map((unit) => unit!.since));
        const evidence = combineUsage(now, [
          { at: seen || null, by: "process", running: keys.some((key) => usage.running.has(key)) },
          {
            at: lastService || null,
            by: "service",
            running: services.some((unit) => unit!.active),
          },
          { at: accesses[index] ?? null, by: "file" },
        ]);
        const candidate = candidates.get(pkg.name);
        const entry: InstalledSoftware = { manager: "apt", id: pkg.id, version: pkg.version };
        if (pkg.summary && (scope === "apps" || isAptApplication(pkg, automatic, protection)))
          entry.summary = pkg.summary;
        if (pkg.size !== null) entry.size = pkg.size;
        if (info.changedAt !== null) entry.changedAt = Math.round(info.changedAt);
        if (automatic) entry.dependency = true;
        if (protection) entry.protection = protection;
        if (candidate) {
          entry.candidate = candidate.version;
          if (candidate.security) entry.security = true;
        }
        if (pkg.held) entry.held = true;
        if (info.services.length) entry.services = Math.min(info.services.length, 200);
        Object.assign(entry, evidence);
        if (info.programs.length && (fileAccess === "strict" || fileAccess === "relative"))
          entry.accessTracked = true;
        entries.push(entry);
      }
      const listsUpdatedAt = updates?.listsUpdatedAt ?? null;
      managers.push({
        manager: "apt",
        available: true,
        total: selected.length,
        checkedAt:
          listsUpdatedAt !== null && listsUpdatedAt >= 0 ? Math.round(listsUpdatedAt) : null,
      });
      autoremovable = await this.#simulate(["autoremove"])
        .then((simulation) => simulation.removed.length)
        .catch(() => null);
    } else managers.push({ manager: "apt", available: false, total: 0, checkedAt: null });

    if (await this.#snapAvailable()) {
      const snaps = await this.#snaps().catch(() => null);
      const versions = this.#updates.snap?.versions;
      let total = 0;
      for (const snap of snaps ?? []) {
        const protection = snapProtection(snap.name, snap.type);
        if (scope === "apps" && protection) continue;
        total++;
        const key = `snap:${snap.name}`;
        const entry: InstalledSoftware = { manager: "snap", id: snap.name, version: snap.version };
        if (snap.summary) entry.summary = snap.summary;
        if (snap.size !== null) entry.size = snap.size;
        if (snap.installedAt !== null) entry.changedAt = snap.installedAt;
        if (protection) {
          entry.protection = protection;
          entry.dependency = true;
        }
        const candidate = versions?.get(snap.name);
        if (candidate) entry.candidate = candidate;
        if (snap.held) entry.held = true;
        if (snap.services) entry.services = Math.min(snap.services, 200);
        Object.assign(
          entry,
          combineUsage(now, [
            {
              at: usage.lastSeen.get(key) ?? null,
              by: "process",
              running: usage.running.has(key),
            },
            { at: null, by: "service", running: snap.activeServices > 0 },
          ]),
        );
        entries.push(entry);
      }
      managers.push({
        manager: "snap",
        available: snaps !== null,
        total,
        checkedAt: this.#updates.snap?.at ?? null,
      });
    }

    if (await findExecutable("flatpak")) {
      const versions = this.#updates.flatpak?.versions;
      const kinds = scope === "apps" ? (["app"] as const) : (["app", "runtime"] as const);
      let total = 0;
      for (const kind of kinds) {
        for (const flatpak of await this.#flatpaks(kind).catch(() => [] as FlatpakPackage[])) {
          total++;
          const key = `flatpak:${flatpak.application}`;
          const entry: InstalledSoftware = {
            manager: "flatpak",
            id: flatpak.ref,
            version: flatpak.version || "—",
          };
          if (flatpak.name && flatpak.name !== flatpak.application) entry.name = flatpak.name;
          if (flatpak.size !== null) entry.size = flatpak.size;
          const [, id, arch, branch] = flatpak.ref.split("/");
          const active = await lstat(
            hostPath(this.#paths, `/var/lib/flatpak/${kind}/${id}/${arch}/${branch}/active`),
          ).catch(() => null);
          if (active) entry.changedAt = Math.round(active.mtimeMs);
          if (kind === "runtime") {
            entry.dependency = true;
            entry.protection = "flatpak-runtime";
          }
          const candidate = versions?.get(flatpak.ref.replace(/^\w+\//, ""));
          if (candidate) entry.candidate = candidate;
          Object.assign(
            entry,
            combineUsage(now, [
              {
                at: usage.lastSeen.get(key) ?? null,
                by: "process",
                running: usage.running.has(key),
              },
            ]),
          );
          entries.push(entry);
        }
      }
      managers.push({
        manager: "flatpak",
        available: true,
        total,
        checkedAt: this.#updates.flatpak?.at ?? null,
      });
    }

    if (!managers.some((manager) => manager.available))
      throw new UnavailableError("tool-missing", "No supported package manager is installed");
    entries.sort((a, b) => a.id.localeCompare(b.id) || a.manager.localeCompare(b.manager));
    return {
      source: this.source,
      scope,
      generatedAt: now,
      managers,
      usage: { fileAccess, observedSince: usage.observedSince },
      autoremovable,
      truncated: entries.length > 5000,
      entries: entries.slice(0, 5000),
    };
  }

  async #aptPlan(request: SoftwarePlanRequest): Promise<SoftwarePlan> {
    const dpkg = await this.#dpkg();
    if (request.kind === "remove") {
      const missing = request.ids.filter((id) => !dpkg.find(id));
      if (missing.length) {
        const plan: Omit<SoftwarePlan, "digest" | "source"> = {
          request,
          packages: [],
          freedBytes: null,
          blocked: missing.map((id) => ({ id, reason: "not-installed" })),
          warnings: [],
        };
        return { source: this.source, ...plan, digest: planDigest(plan) };
      }
    }
    const simulation = await this.#simulate(
      request.kind === "autoremove"
        ? ["autoremove", ...(request.purge ? ["--purge"] : [])]
        : [request.purge ? "purge" : "remove", "--", ...request.ids],
    );
    const usage = this.#usage?.snapshot() ?? NO_USAGE;
    const removed = simulation.removed
      .map((entry) => dpkg.find(entry.id))
      .filter((pkg): pkg is DpkgPackage => pkg !== undefined);
    const files = await mapLimit(removed, 8, (pkg) => this.#packageFiles(pkg));
    const activity = await this.#unitActivity(files.flatMap((entry) => entry.services));
    const active = new Set(
      removed
        .filter(
          (pkg, index) =>
            files[index]!.services.some((unit) => activity.get(unit)?.active) ||
            [`apt:${pkg.id}`, `apt:${pkg.name}`].some((key) => usage.running.has(key)),
        )
        .map((pkg) => pkg.id),
    );
    return aptPlan({
      request,
      simulation,
      find: (id) => dpkg.find(id),
      rules: dpkg.rules,
      running: (pkg) => active.has(pkg.id),
      source: this.source,
    });
  }

  async #simulate(args: string[]): Promise<AptSimulation> {
    const result = await runCapture(await tool("apt-get"), ["-s", ...args], {
      timeoutMs: 90_000,
      env: APT_ENV,
      maxOutputBytes: 4 * 1024 * 1024,
    });
    if (result.exitCode !== 0) throw new SoftwareError("failed", "SOFTWARE_PLAN_FAILED");
    return parseAptSimulation(result.output);
  }

  async #dpkg(): Promise<DpkgState> {
    const query = await tool("dpkg-query");
    const [listing, depends, native, extended] = await Promise.all([
      runCommand(query, ["--show", `--showformat=${DPKG_QUERY_FORMAT}`], {
        timeoutMs: 60_000,
        maxBytes: 32 * 1024 * 1024,
      }),
      // dpkg-query exits 1 when EveryOS is not installed as a package (development).
      runCommand(query, ["--show", "--showformat=${Depends}", "everyos"], {
        timeoutMs: 10_000,
        okExitCodes: [1],
      }).catch(() => ""),
      runCommand(await tool("dpkg"), ["--print-architecture"], { timeoutMs: 10_000 }),
      readFile(hostPath(this.#paths, "/var/lib/apt/extended_states"), "utf8").catch(() => ""),
    ]);
    const packages = parseDpkgPackages(listing);
    const byId = new Map(packages.map((pkg) => [pkg.id, pkg]));
    const arch = native.trim();
    return {
      packages,
      native: arch,
      auto: parseExtendedStates(extended),
      rules: { everyosDependencies: new Set(parseDependsNames(depends)), kernel: this.#kernel },
      // APT prints native Multi-Arch: same packages without the qualifier dpkg-query adds.
      find: (id) =>
        byId.get(id) ??
        byId.get(`${id}:${arch}`) ??
        (id.endsWith(`:${arch}`) ? byId.get(id.slice(0, -arch.length - 1)) : undefined),
    };
  }

  async #packageFiles(pkg: DpkgPackage): Promise<PackageFiles> {
    for (const stem of new Set([pkg.id, `${pkg.name}:${pkg.arch}`, pkg.name])) {
      const path = hostPath(this.#paths, `/var/lib/dpkg/info/${stem}.list`);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) continue;
      const text = await readFile(path, "utf8").catch(() => "");
      const programs: string[] = [];
      const services: string[] = [];
      for (const line of text.split("\n")) {
        if (programs.length < 64 && isProgramPath(line)) programs.push(line);
        const unit = serviceUnitOf(line);
        if (unit && services.length < 32 && /^[A-Za-z0-9:_.\\-]{1,200}$/.test(unit))
          services.push(unit);
      }
      return { changedAt: info.mtimeMs, programs, services };
    }
    return { changedAt: null, programs: [], services: [] };
  }

  /** Latest access to a program that came after its installation, or null. */
  async #lastAccess(programs: string[]): Promise<number | null> {
    let latest: number | null = null;
    for (const program of programs) {
      const info = await lstat(hostPath(this.#paths, program)).catch(() => null);
      if (!info?.isFile()) continue;
      if (info.atimeMs > Math.max(info.mtimeMs, info.ctimeMs) + INSTALL_MARGIN_MS)
        latest = Math.max(latest ?? 0, info.atimeMs);
    }
    return latest;
  }

  async #unitActivity(units: string[]): Promise<Map<string, { active: boolean; since: number }>> {
    const result = new Map<string, { active: boolean; since: number }>();
    const systemctl = units.length ? await findExecutable("systemctl") : null;
    if (!systemctl) return result;
    const uptime = Number(
      (await readFile(hostPath(this.#paths, "/proc/uptime"), "utf8").catch(() => "")).split(" ")[0],
    );
    const boot = Number.isFinite(uptime) && uptime > 0 ? this.#now() - uptime * 1000 : null;
    const unique = [...new Set(units)];
    for (let index = 0; index < unique.length; index += 200) {
      const output = await runCommand(
        systemctl,
        [
          "show",
          "--property=Id,ActiveState,InactiveEnterTimestampMonotonic",
          "--",
          ...unique.slice(index, index + 200),
        ],
        { timeoutMs: 20_000, maxBytes: 4 * 1024 * 1024 },
      ).catch(() => "");
      for (const [unit, activity] of parseUnitActivity(output))
        result.set(unit, {
          active: activity.active,
          since:
            boot !== null && activity.inactiveSince > 0 ? boot + activity.inactiveSince / 1000 : 0,
        });
    }
    return result;
  }

  async #fileAccess(): Promise<FileAccessTracking> {
    for (const source of ["/proc/1/mountinfo", "/proc/self/mountinfo"]) {
      const text = await readFile(hostPath(this.#paths, source), "utf8").catch(() => null);
      if (text) return fileAccessTracking(text, "/usr/bin");
    }
    return "unknown";
  }

  async #snapAvailable(): Promise<boolean> {
    const socket = await stat(hostPath(this.#paths, SNAPD_SOCKET)).catch(() => null);
    return Boolean(socket?.isSocket() && (await findExecutable("snap")));
  }

  async #snaps(): Promise<SnapPackage[]> {
    return parseSnapList(await this.#snapd("/v2/snaps"));
  }

  async #flatpaks(kind: "app" | "runtime"): Promise<FlatpakPackage[]> {
    const output = await runCommand(
      await tool("flatpak"),
      ["list", "--system", `--${kind}`, "--columns=ref,application,name,version,size,active:f"],
      { timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 },
    );
    return parseFlatpakList(output, kind);
  }
}

async function tool(name: string): Promise<string> {
  const path = await findExecutable(name);
  if (!path) throw new UnavailableError("tool-missing", `${name} is not installed`);
  return path;
}

/** GET from snapd's local REST API (read-only; root and users may read). */
function snapdGet(path: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { socketPath: SNAPD_SOCKET, path, method: "GET", headers: { Host: "localhost" } },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 16 * 1024 * 1024) request.destroy(new Error("snapd response too large"));
          else chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(new Error("snapd answered with invalid JSON"));
          }
        });
        response.on("error", reject);
      },
    );
    request.setTimeout(20_000, () =>
      request.destroy(new CommandError("timeout", "snapd timed out")),
    );
    request.on("error", reject);
    request.end();
  });
}

/** The real host's software manager; it reports which package managers exist. */
export function createSoftwareManager(options: SoftwareManagerOptions = {}): SoftwareManagerApi {
  return new HostSoftwareManager(options);
}
