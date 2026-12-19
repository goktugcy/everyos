import type {
  InstalledSoftware,
  SoftwareApplyEvent,
  SoftwareInventory,
  SoftwarePlan,
  SoftwarePlanRequest,
  UpdatePackageChange,
  SoftwareScope,
  SoftwareWarning,
} from "@everyos/shared";
import { nameWarnings } from "../software/classify.ts";
import {
  planDigest,
  SoftwareError,
  type SoftwareApplyParams,
  type SoftwareManagerApi,
} from "../software/manager.ts";

interface SimulatedPackage extends InstalledSoftware {
  /** Removed together with this package (APT reverse dependencies). */
  dependents?: string[];
  /** Shown only in the "all" scope. */
  library?: true;
  section?: string;
}

const DAY = 24 * 60 * 60_000;

function catalog(now: number): SimulatedPackage[] {
  return [
    {
      manager: "apt",
      id: "nginx",
      version: "1.24.0-2ubuntu7.1",
      summary: "small, powerful, scalable web/proxy server",
      size: 1_420_000,
      changedAt: now - 120 * DAY,
      services: 1,
      usedAt: now,
      usedBy: "service",
      running: true,
      accessTracked: true,
      dependents: ["nginx-extras"],
    },
    {
      manager: "apt",
      id: "nginx-extras",
      version: "1.24.0-2ubuntu7.1",
      summary: "nginx web/proxy server (extended version)",
      size: 3_100_000,
      changedAt: now - 120 * DAY,
      accessTracked: true,
    },
    {
      manager: "apt",
      id: "htop",
      version: "3.3.0-4build1",
      summary: "interactive processes viewer",
      size: 434_000,
      changedAt: now - 200 * DAY,
      usedAt: now - 3 * DAY,
      usedBy: "process",
      accessTracked: true,
      candidate: "3.3.0-4build2",
    },
    {
      manager: "apt",
      id: "vim",
      version: "2:9.1.0016-1ubuntu7.2",
      summary: "Vi IMproved - enhanced vi editor",
      size: 4_100_000,
      changedAt: now - 300 * DAY,
      usedAt: now - 41 * DAY,
      usedBy: "file",
      accessTracked: true,
    },
    {
      manager: "apt",
      id: "cowsay",
      version: "3.03+dfsg2-8",
      summary: "configurable talking cow",
      size: 93_000,
      changedAt: now - 410 * DAY,
      accessTracked: true,
    },
    {
      manager: "apt",
      id: "openssh-server",
      version: "1:9.6p1-3ubuntu13.5",
      summary: "secure shell (SSH) server, for secure access from remote machines",
      size: 2_000_000,
      changedAt: now - 60 * DAY,
      services: 1,
      usedAt: now,
      usedBy: "service",
      running: true,
      accessTracked: true,
    },
    {
      manager: "apt",
      id: "docker-ce",
      version: "5:29.7.0-1~ubuntu.24.04~noble",
      summary: "Docker: the open-source application container engine",
      size: 104_000_000,
      changedAt: now - 30 * DAY,
      services: 1,
      usedAt: now,
      usedBy: "service",
      running: true,
      accessTracked: true,
      candidate: "5:29.8.0-1~ubuntu.24.04~noble",
    },
    {
      manager: "apt",
      id: "python3",
      version: "3.12.3-0ubuntu2",
      summary: "interactive high-level object-oriented language (default python3 version)",
      size: 92_000,
      changedAt: now - 90 * DAY,
      protection: "everyos",
      usedAt: now,
      usedBy: "process",
      running: true,
      accessTracked: true,
    },
    {
      manager: "apt",
      id: "linux-image-6.8.0-1015-raspi",
      version: "6.8.0-1015.17",
      summary: "Linux kernel image for version 6.8.0 on ARMv8 SMP",
      size: 15_800_000,
      changedAt: now - 20 * DAY,
      protection: "running-kernel",
    },
    {
      manager: "apt",
      id: "bash",
      version: "5.2.21-2ubuntu4",
      size: 1_900_000,
      changedAt: now - 300 * DAY,
      protection: "essential",
      library: true,
    },
    {
      manager: "apt",
      id: "libpcre2-8-0",
      version: "10.42-4ubuntu2",
      size: 650_000,
      changedAt: now - 300 * DAY,
      dependency: true,
      library: true,
    },
    {
      manager: "snap",
      id: "lxd",
      version: "5.21.2-2f4ba6b",
      summary: "LXD - container and VM manager",
      size: 98_000_000,
      changedAt: now - 75 * DAY,
      services: 2,
      usedAt: now - 12 * DAY,
      usedBy: "process",
    },
    {
      manager: "snap",
      id: "hello-world",
      version: "6.4",
      summary: "The 'hello-world' of snaps",
      size: 20_480,
      changedAt: now - 500 * DAY,
      candidate: "6.5",
    },
    {
      manager: "snap",
      id: "core22",
      version: "20241001",
      size: 77_000_000,
      changedAt: now - 40 * DAY,
      protection: "snap-system",
      dependency: true,
    },
    {
      manager: "flatpak",
      id: "app/org.gnome.Calculator/aarch64/stable",
      name: "Calculator",
      version: "46.1",
      size: 6_200_000,
      changedAt: now - 15 * DAY,
      usedAt: now - 9 * DAY,
      usedBy: "process",
    },
    {
      manager: "flatpak",
      id: "runtime/org.gnome.Platform/aarch64/46",
      name: "GNOME Application Platform version 46",
      version: "",
      size: 980_000_000,
      changedAt: now - 15 * DAY,
      protection: "flatpak-runtime",
      dependency: true,
    },
  ];
}

const UNUSED = [
  { id: "libllvm17t64", version: "1:17.0.6-9ubuntu1", size: 110_000_000 },
  { id: "linux-image-6.8.0-1012-raspi", version: "6.8.0-1012.13", size: 15_700_000 },
];

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * Development stand-in for installed software (labelled "simulated"):
 * removals and upgrades only change this in-memory list. Never used in production.
 */
export function createSoftwareSimulator(now: () => number = Date.now): SoftwareManagerApi {
  let packages = catalog(now());
  let unused = [...UNUSED];
  const strip = ({ dependents: _d, library: _l, section: _s, ...entry }: SimulatedPackage) => entry;

  function plan(request: SoftwarePlanRequest): SoftwarePlan {
    const result: Omit<SoftwarePlan, "digest" | "source"> = {
      request,
      packages: [],
      freedBytes: 0,
      blocked: [],
      warnings: [],
    };
    if (request.kind === "autoremove") {
      result.packages = unused.map((entry) => ({ ...entry, reason: "unused" as const }));
      if (!unused.length) result.blocked.push({ id: "apt", reason: "nothing-to-remove" });
    } else {
      for (const id of request.ids) {
        const entry = packages.find((pkg) => pkg.manager === request.manager && pkg.id === id);
        if (!entry) {
          result.blocked.push({ id, reason: "not-installed" });
          continue;
        }
        for (const [target, reason] of [
          [entry, "selected"] as const,
          ...(entry.dependents ?? [])
            .map((name) => packages.find((pkg) => pkg.id === name))
            .filter((pkg): pkg is SimulatedPackage => pkg !== undefined)
            .map((pkg) => [pkg, "dependent"] as const),
        ]) {
          if (result.packages.some((item) => item.id === target.id)) continue;
          result.packages.push({
            id: target.id,
            version: target.version || null,
            size: target.size ?? null,
            reason,
          });
          if (target.protection) result.blocked.push({ id: target.id, reason: target.protection });
          const warnings: SoftwareWarning[] = nameWarnings(target.id);
          if (target.running) warnings.push("running");
          for (const warning of warnings) result.warnings.push({ id: target.id, reason: warning });
        }
      }
    }
    result.freedBytes = result.packages.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
    return { source: "simulated", ...result, digest: planDigest(result) };
  }

  return {
    source: "simulated",
    inventory(scope: SoftwareScope): Promise<SoftwareInventory> {
      const entries = packages
        .filter((pkg) => scope === "all" || (!pkg.library && !pkg.dependency))
        .map(strip)
        .sort((a, b) => a.id.localeCompare(b.id));
      const total = (manager: string) => entries.filter((pkg) => pkg.manager === manager).length;
      return Promise.resolve({
        source: "simulated",
        scope,
        generatedAt: now(),
        managers: [
          {
            manager: "apt",
            available: true,
            total: total("apt"),
            checkedAt: now() - 6 * 3_600_000,
          },
          { manager: "snap", available: true, total: total("snap"), checkedAt: null },
          { manager: "flatpak", available: true, total: total("flatpak"), checkedAt: null },
        ],
        usage: { fileAccess: "relative", observedSince: now() - 45 * DAY },
        autoremovable: unused.length,
        truncated: false,
        entries,
      });
    },
    plan: (request) => Promise.resolve(plan(request)),
    async check(signal) {
      await wait(150, signal);
      return {
        source: "simulated",
        managers: (["snap", "flatpak"] as const).map((manager) => ({
          manager,
          ok: true,
          updates: packages.filter((pkg) => pkg.manager === manager && pkg.candidate).length,
        })),
      };
    },
    async *apply(params: SoftwareApplyParams, signal): AsyncGenerator<SoftwareApplyEvent> {
      if (params.action === "upgrade") {
        const targets = packages.filter(
          (pkg) => pkg.manager === params.upgrade.manager && params.upgrade.ids.includes(pkg.id),
        );
        if (targets.length !== params.upgrade.ids.length)
          throw new SoftwareError("invalid", "SOFTWARE_NOT_INSTALLED");
        const changes: UpdatePackageChange[] = [];
        for (const target of targets) {
          await wait(120, signal);
          if (signal.aborted) return;
          yield {
            type: "line",
            text: `${target.id} ${target.candidate ?? target.version} refreshed`,
          };
          if (target.candidate) {
            changes.push({
              id: target.id,
              kind: "upgraded",
              ...(target.name ? { name: target.name } : {}),
              before: target.version,
              after: target.candidate,
            });
            target.version = target.candidate;
          }
          delete target.candidate;
        }
        yield {
          type: "done",
          ok: true,
          exitCode: 0,
          changed: changes.length,
          busy: false,
          changes,
        };
        return;
      }
      const current = plan(params.request);
      if (current.digest !== params.digest)
        throw new SoftwareError("conflict", "SOFTWARE_PLAN_CHANGED");
      if (current.blocked.length) throw new SoftwareError("blocked", "SOFTWARE_REMOVAL_BLOCKED");
      yield { type: "line", text: "Reading package lists... (simulated)" };
      for (const target of current.packages) {
        await wait(120, signal);
        if (signal.aborted) return;
        yield {
          type: "line",
          text: `${params.request.purge ? "Purging" : "Removing"} ${target.id} (${target.version ?? "—"}) ...`,
        };
      }
      const removed = new Set(current.packages.map((entry) => entry.id));
      if (params.request.kind === "autoremove") unused = [];
      else packages = packages.filter((pkg) => !removed.has(pkg.id));
      yield {
        type: "done",
        ok: true,
        exitCode: 0,
        changed: removed.size,
        busy: false,
        changes: current.packages.map((entry) => ({
          id: entry.id,
          kind: "removed",
          before: entry.version,
          after: null,
        })),
      };
    },
  };
}
