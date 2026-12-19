import type { FileAccessTracking } from "@everyos/shared";

/*
 * Parsers for package-manager output read in the C locale. Every parser is
 * total: malformed lines are skipped, and every string is length-bounded
 * before it reaches the agent contract.
 */

export interface DpkgPackage {
  /** `${binary:Package}`: the name, qualified with the architecture when it is foreign. */
  id: string;
  name: string;
  arch: string;
  version: string;
  /** Bytes (dpkg reports KiB). */
  size: number | null;
  essential: boolean;
  priority: string;
  section: string;
  summary: string;
  held: boolean;
}

/** `dpkg-query -W` with {@link DPKG_QUERY_FORMAT}. */
export const DPKG_QUERY_FORMAT =
  "${db:Status-Abbrev}\\t${binary:Package}\\t${Package}\\t${Architecture}\\t${Version}\\t${Installed-Size}\\t${Essential}\\t${Priority}\\t${Section}\\t${binary:Summary}\\n";

export function parseDpkgPackages(text: string): DpkgPackage[] {
  const packages: DpkgPackage[] = [];
  for (const line of text.split("\n")) {
    const fields = line.split("\t");
    if (fields.length < 10) continue;
    const [status, id, name, arch, version, size, essential, priority, section] = fields;
    // "ii " installed, "hi " installed and held; config-only or half-installed packages are skipped.
    if (!status || status[1] !== "i" || !/^[ih]$/.test(status[0]!)) continue;
    if (!id || !name || !version || !/^[a-z0-9][a-z0-9+.-]*(?::[a-z0-9-]+)?$/.test(id)) continue;
    const kib = Number(size);
    packages.push({
      id: id.slice(0, 160),
      name: name.slice(0, 128),
      arch: (arch ?? "").slice(0, 32),
      version: version.slice(0, 128),
      size: size && Number.isFinite(kib) && kib >= 0 ? kib * 1024 : null,
      essential: essential === "yes",
      priority: (priority ?? "").slice(0, 32),
      section: (section ?? "").slice(0, 64),
      summary: fields.slice(9).join(" ").trim().slice(0, 160),
      held: status[0] === "h",
    });
  }
  return packages;
}

/** `/var/lib/apt/extended_states`: names of automatically installed packages, by architecture. */
export function parseExtendedStates(text: string): Map<string, Set<string>> {
  const auto = new Map<string, Set<string>>();
  for (const stanza of text.split(/\n\s*\n/)) {
    const name = /^Package:\s*(\S+)/m.exec(stanza)?.[1];
    const arch = /^Architecture:\s*(\S+)/m.exec(stanza)?.[1] ?? "";
    if (!name || !/^Auto-Installed:\s*1\s*$/m.test(stanza)) continue;
    const set = auto.get(name) ?? new Set<string>();
    set.add(arch);
    auto.set(name, set);
  }
  return auto;
}

export function isAutoInstalled(auto: Map<string, Set<string>>, pkg: DpkgPackage): boolean {
  const arches = auto.get(pkg.name);
  // APT records "Architecture: all" packages under the native architecture.
  return Boolean(arches && (arches.has(pkg.arch) || pkg.arch === "all"));
}

/** Package names (alternatives included) from a `Depends` field. */
export function parseDependsNames(text: string): string[] {
  const names = new Set<string>();
  for (const part of text.split(/[,|]/)) {
    const name = /^\s*([a-z0-9][a-z0-9+.-]*)/.exec(part)?.[1];
    if (name) names.add(name);
  }
  return [...names];
}

export interface AptSimulation {
  removed: { id: string; version: string | null }[];
  installed: string[];
}

/** `apt-get -s remove|purge|autoremove` (C locale). */
export function parseAptSimulation(text: string): AptSimulation {
  const removed: AptSimulation["removed"] = [];
  const installed: string[] = [];
  for (const line of text.split("\n")) {
    const remove = /^(?:Remv|Purg)\s+(\S+)(?:\s+\[([^\]]*)\])?/.exec(line);
    if (remove) {
      removed.push({ id: remove[1]!.slice(0, 160), version: remove[2]?.slice(0, 128) || null });
      continue;
    }
    const install = /^Inst\s+(\S+)/.exec(line);
    if (install) installed.push(install[1]!.slice(0, 160));
  }
  // `Purg` follows `Remv` for the same package when purging.
  const seen = new Set<string>();
  return {
    removed: removed.filter((entry) => !seen.has(entry.id) && seen.add(entry.id)),
    installed: [...new Set(installed)],
  };
}

const unescapeMount = (value: string) =>
  value.replace(/\\(\d{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));

/**
 * Atime behaviour of the mount that holds `path`, from `/proc/<pid>/mountinfo`.
 * `relatime` (the Linux default) updates an access time at most once a day.
 */
export function fileAccessTracking(mountinfo: string, path: string): FileAccessTracking {
  let best: { point: string; options: string[] } | null = null;
  for (const line of mountinfo.split("\n")) {
    const fields = line.split(" ");
    if (fields.length < 7 || !fields[4]?.startsWith("/")) continue;
    const point = unescapeMount(fields[4]);
    const inside = point === "/" || path === point || path.startsWith(`${point}/`);
    // A later mount over the same point hides the earlier one.
    if (inside && (!best || point.length >= best.point.length))
      best = { point, options: (fields[5] ?? "").split(",") };
  }
  if (!best) return "unknown";
  if (best.options.includes("noatime")) return "disabled";
  if (best.options.includes("relatime")) return "relative";
  return "strict";
}

export interface SnapPackage {
  name: string;
  version: string;
  revision?: string;
  type: string;
  summary: string;
  size: number | null;
  installedAt: number | null;
  held: boolean;
  services: number;
  activeServices: number;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.slice(0, max) : "";

/** `GET /v2/snaps` from snapd's REST API. */
export function parseSnapList(json: unknown): SnapPackage[] {
  const result = (json as { result?: unknown } | null)?.result;
  if (!Array.isArray(result)) return [];
  const snaps: SnapPackage[] = [];
  for (const raw of result.slice(0, 2000)) {
    if (!raw || typeof raw !== "object") continue;
    const snap = raw as Record<string, unknown>;
    const name = text(snap.name, 64);
    if (!/^[a-z0-9](?:-?[a-z0-9]){0,39}$/.test(name)) continue;
    const apps = Array.isArray(snap.apps) ? (snap.apps as Record<string, unknown>[]) : [];
    const daemons = apps.filter((app) => app && typeof app.daemon === "string" && app.daemon);
    const size = Number(snap["installed-size"]);
    const installed = Date.parse(text(snap["install-date"], 64));
    snaps.push({
      name,
      version: text(snap.version, 128) || "—",
      ...(typeof snap.revision === "string" || typeof snap.revision === "number"
        ? { revision: String(snap.revision).slice(0, 128) }
        : {}),
      type: text(snap.type, 16) || "app",
      summary: text(snap.summary, 160),
      size: Number.isFinite(size) && size >= 0 ? size : null,
      installedAt: Number.isFinite(installed) ? installed : null,
      held: typeof snap.hold === "string" && snap.hold.length > 0,
      services: daemons.length,
      activeServices: daemons.filter((app) => app.active === true).length,
    });
  }
  return snaps;
}

/** `snap refresh --list`: snaps with an available update and their new version. */
export function parseSnapRefreshList(output: string): Map<string, string> {
  const updates = new Map<string, string>();
  for (const line of output.split("\n")) {
    const [name, version] = line.trim().split(/\s+/);
    if (!name || !version || name === "Name") continue;
    if (/^[a-z0-9](?:-?[a-z0-9]){0,39}$/.test(name)) updates.set(name, version.slice(0, 128));
  }
  return updates;
}

export interface FlatpakPackage {
  /** `app/<id>/<arch>/<branch>` or `runtime/…`. */
  ref: string;
  application: string;
  name: string;
  version: string;
  commit?: string;
  size: number | null;
}

/** GLib's `g_format_size` output (decimal units), e.g. "1.2 MB" or "512 bytes". */
export function parseFormattedSize(value: string): number | null {
  const match = /^([\d.,]+)\s*(bytes?|kB|MB|GB|TB)$/.exec(value.trim());
  if (!match) return null;
  const number = Number(match[1]!.replace(",", "."));
  const unit = { byte: 1, bytes: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[match[2]!] ?? NaN;
  const bytes = Math.round(number * unit);
  return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

const FLATPAK_PARTIAL_REF =
  /^([A-Za-z_][A-Za-z0-9_.-]{0,254})\/([A-Za-z0-9_]{1,32})\/([A-Za-z0-9_][A-Za-z0-9_.-]{0,63})$/;

/** Normalises a Flatpak ref (with or without its kind) to `<kind>/<id>/<arch>/<branch>`. */
export function flatpakRef(kind: "app" | "runtime", ref: string): string | null {
  const partial = ref.replace(/^(?:app|runtime)\//, "");
  return FLATPAK_PARTIAL_REF.test(partial) ? `${kind}/${partial}` : null;
}

/** `flatpak list --columns=ref,application,name,version,size` (tab-separated without a TTY). */
export function parseFlatpakList(output: string, kind: "app" | "runtime"): FlatpakPackage[] {
  const packages: FlatpakPackage[] = [];
  for (const line of output.split("\n")) {
    const [rawRef, application, name, version, size, commit] = line.split("\t");
    const ref = rawRef ? flatpakRef(kind, rawRef.trim()) : null;
    if (!ref || !application) continue;
    packages.push({
      ref,
      application: application.trim().slice(0, 255),
      name: (name ?? "").trim().slice(0, 128),
      version: (version ?? "").trim().slice(0, 128),
      ...(commit?.trim() ? { commit: commit.trim().slice(0, 64) } : {}),
      size: size ? parseFormattedSize(size) : null,
    });
  }
  return packages;
}

/** `flatpak remote-ls --updates --columns=ref,version`: partial refs with their new version. */
export function parseFlatpakUpdates(output: string): Map<string, string> {
  const updates = new Map<string, string>();
  for (const line of output.split("\n")) {
    const [ref, version] = line.split("\t");
    const partial = ref?.trim().replace(/^(?:app|runtime)\//, "");
    if (partial && FLATPAK_PARTIAL_REF.test(partial))
      updates.set(partial, (version ?? "").trim().slice(0, 128) || "—");
  }
  return updates;
}

export interface UnitActivity {
  active: boolean;
  /** Monotonic microseconds when the unit last became inactive (0: never this boot). */
  inactiveSince: number;
}

/** `systemctl show -p Id,ActiveState,InactiveEnterTimestampMonotonic -- <units…>`. */
export function parseUnitActivity(output: string): Map<string, UnitActivity> {
  const units = new Map<string, UnitActivity>();
  for (const block of output.split(/\n\s*\n/)) {
    const id = /^Id=(.+)$/m.exec(block)?.[1];
    if (!id) continue;
    const state = /^ActiveState=(.+)$/m.exec(block)?.[1] ?? "";
    const inactive = Number(/^InactiveEnterTimestampMonotonic=(\d+)$/m.exec(block)?.[1] ?? 0);
    units.set(id, {
      active: ["active", "reloading", "activating", "deactivating"].includes(state),
      inactiveSince: Number.isFinite(inactive) ? inactive : 0,
    });
  }
  return units;
}

/** Snap that owns a process, from its cgroup (`snap.<name>.<app>…`) or executable path. */
export function snapOfProcess(cgroup: string, exe: string | null): string | null {
  for (const line of cgroup.split("\n")) {
    const leaf = line.slice(line.lastIndexOf("/") + 1);
    const match = /^snap\.([a-z0-9](?:-?[a-z0-9]){0,39})\.[^/]+\.(?:service|scope)$/.exec(leaf);
    if (match) return match[1]!;
  }
  return exe ? (/^\/snap\/([a-z0-9](?:-?[a-z0-9]){0,39})\//.exec(exe)?.[1] ?? null) : null;
}

/** Flatpak application that owns a process, from its `app-flatpak-<id>-<n>.scope` cgroup. */
export function flatpakOfProcess(cgroup: string): string | null {
  for (const line of cgroup.split("\n")) {
    const leaf = line.slice(line.lastIndexOf("/") + 1);
    const match = /^app-flatpak-([A-Za-z_][A-Za-z0-9_.-]{0,254})-\d+\.scope$/.exec(leaf);
    if (match) return match[1]!;
  }
  return null;
}

/** dpkg lists `/bin/x`; a merged-/usr system runs it as `/usr/bin/x`. */
export function canonicalPackagePath(path: string): string {
  return path.replace(/^\/(bin|sbin|lib|lib32|lib64|libx32)\//, "/usr/$1/");
}

/** Files whose access time shows that a package was run. */
export function isProgramPath(path: string): boolean {
  return /^\/(?:usr\/)?(?:s?bin|games)\/[^/]+$|^\/usr\/libexec\/.+$/.test(path);
}

/** Plain systemd service units (not templates) shipped by a package. */
export function serviceUnitOf(path: string): string | null {
  return /^\/(?:usr\/)?lib\/systemd\/system\/([^/@]+\.service)$/.exec(path)?.[1] ?? null;
}
