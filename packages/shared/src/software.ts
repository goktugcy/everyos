import type { UpdatePackageChange } from "./updates.ts";

/*
 * Installed host software (docs/updates.md, "Installed software"). APT, Snap and
 * Flatpak programs are listed read-only. Removal and Snap/Flatpak upgrades run
 * only as explicit administrator jobs, and a removal only after its exact plan
 * was previewed and confirmed.
 */

export const SOFTWARE_MANAGERS = ["apt", "snap", "flatpak"] as const;
export type SoftwareManager = (typeof SOFTWARE_MANAGERS)[number];

/** `apps`: what an administrator installed; `all`: every package, including libraries. */
export const SOFTWARE_SCOPES = ["apps", "all"] as const;
export type SoftwareScope = (typeof SOFTWARE_SCOPES)[number];

/** At most this many programs are removed by one confirmed request. */
export const SOFTWARE_REMOVE_LIMIT = 20;

/** Why EveryOS never offers to remove a package. */
export const SOFTWARE_PROTECTIONS = [
  /** dpkg `Essential: yes`. */
  "essential",
  /** APT priority required or important: part of the base system. */
  "base-system",
  /** EveryOS itself or one of its package dependencies. */
  "everyos",
  /** The kernel the host is running. */
  "running-kernel",
  /** Snap bases, snapd, kernel and gadget snaps. */
  "snap-system",
  /** Flatpak runtimes; Flatpak removes them with the last app that uses them. */
  "flatpak-runtime",
] as const;
export type SoftwareProtection = (typeof SOFTWARE_PROTECTIONS)[number];

/** Where the most recent evidence of use came from. */
export const SOFTWARE_USAGE_SOURCES = ["process", "file", "service"] as const;
export type SoftwareUsageSource = (typeof SOFTWARE_USAGE_SOURCES)[number];

/**
 * One installed program. Optional fields are omitted when empty so that a
 * full package list stays well within the agent's message limit.
 */
export interface InstalledSoftware {
  manager: SoftwareManager;
  /** APT: `package` or `package:arch`; Snap: name; Flatpak: `app/<id>/<arch>/<branch>`. */
  id: string;
  /** Human-readable name when it differs from the id (Flatpak). */
  name?: string;
  version: string;
  summary?: string;
  /** Bytes on disk. */
  size?: number;
  /** Last installation or upgrade (ms). */
  changedAt?: number;
  /** Installed automatically as a dependency (APT) or a runtime (Flatpak). */
  dependency?: true;
  protection?: SoftwareProtection;
  /** A newer version that the package manager offers. */
  candidate?: string;
  security?: true;
  /** Held back by the administrator (`apt-mark hold`, `snap refresh --hold`). */
  held?: true;
  /** systemd services shipped by the package. */
  services?: number;
  /** Most recent evidence of use (ms). */
  usedAt?: number;
  usedBy?: SoftwareUsageSource;
  /** A process or service of this package is running now. */
  running?: true;
  /**
   * File access times are reliable for this package, so a missing `usedAt`
   * means it was not run since it was installed or upgraded.
   */
  accessTracked?: true;
}

/** How this host's mount options let file access times show use. */
export type FileAccessTracking = "strict" | "relative" | "disabled" | "unknown";

export interface SoftwareManagerStatus {
  manager: SoftwareManager;
  available: boolean;
  /** Installed packages in the requested scope. */
  total: number;
  /** When the manager last looked for updates (APT: package lists refreshed). */
  checkedAt: number | null;
}

export interface SoftwareInventory {
  source: "host" | "simulated";
  scope: SoftwareScope;
  generatedAt: number;
  managers: SoftwareManagerStatus[];
  usage: {
    fileAccess: FileAccessTracking;
    /** EveryOS has recorded running programs since then (null: not observing). */
    observedSince: number | null;
  };
  /** APT packages that nothing needs any more (`apt-get autoremove`). */
  autoremovable: number | null;
  /** The list was cut to the agent's limit. */
  truncated: boolean;
  entries: InstalledSoftware[];
}

export type SoftwarePlanRequest =
  | { kind: "remove"; manager: SoftwareManager; ids: string[]; purge: boolean }
  | { kind: "autoremove"; manager: "apt"; purge: boolean };

/** Why a plan cannot run. */
export const SOFTWARE_BLOCKS = [
  ...SOFTWARE_PROTECTIONS,
  "not-installed",
  /** APT would have to install other packages to remove this one. */
  "installs-packages",
  "nothing-to-remove",
] as const;
export type SoftwareBlock = (typeof SOFTWARE_BLOCKS)[number];

/** Consequences an administrator should read before confirming. */
export const SOFTWARE_WARNINGS = [
  /** SSH or VPN access to this server may stop working. */
  "remote-access",
  /** Network configuration or connectivity may stop working. */
  "network",
  /** Docker or another container runtime, and the apps running on it. */
  "containers",
  /** A metapackage: its dependencies can become removable afterwards. */
  "metapackage",
  /** A kernel package that is not running now. */
  "kernel",
  /** A process or service of the package is running now. */
  "running",
] as const;
export type SoftwareWarning = (typeof SOFTWARE_WARNINGS)[number];

export interface SoftwarePlan {
  source: "host" | "simulated";
  request: SoftwarePlanRequest;
  /** Binds a confirmation to exactly this outcome; the agent re-plans before removing. */
  digest: string;
  packages: {
    id: string;
    version: string | null;
    size: number | null;
    /** Selected, removed because it depends on a selected package, or unused. */
    reason: "selected" | "dependent" | "unused";
  }[];
  freedBytes: number | null;
  blocked: { id: string; reason: SoftwareBlock }[];
  warnings: { id: string; reason: SoftwareWarning }[];
}

/** Result of looking for Snap and Flatpak updates. */
export interface SoftwareCheckResult {
  source: "host" | "simulated";
  managers: { manager: "snap" | "flatpak"; ok: boolean; updates: number }[];
}

export type SoftwareApplyEvent =
  | { type: "line"; text: string }
  | {
      type: "done";
      ok: boolean;
      exitCode: number | null;
      changed: number | null;
      busy: boolean;
      changes?: UpdatePackageChange[];
      source?: "host" | "simulated";
    };
