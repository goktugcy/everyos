import { mkdir, readdir, readFile, readlink, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { mapLimit } from "../fs-utils.ts";
import { hostPath, REAL_HOST, type HostPaths } from "../host-paths.ts";
import { canonicalPackagePath, flatpakOfProcess, snapOfProcess } from "./parse.ts";

/*
 * Which installed programs run on this host, observed by sampling /proc. Only
 * the owning package and the time it was last seen are kept: no command
 * lines, arguments, users or paths are stored. Usage keys are
 * `apt:<dpkg list name>`, `snap:<name>` and `flatpak:<application id>`.
 */

export interface UsageSnapshot {
  /** Recording started then; null while nothing has been recorded. */
  observedSince: number | null;
  lastSeen: ReadonlyMap<string, number>;
  /** Keys seen in the most recent sample. */
  running: ReadonlySet<string>;
}

export interface UsageSource {
  snapshot(): UsageSnapshot;
}

const KEY = /^(?:apt|snap|flatpak):[A-Za-z0-9_.+:-]{1,300}$/;
const MAX_KEYS = 20_000;
/** Script interpreters: the program is the script they run, not the interpreter. */
const INTERPRETER =
  /^(?:python[0-9.]*|perl[0-9.]*|ruby[0-9.]*|node(?:js)?|bash|sh|dash|php[0-9.]*|lua[0-9.]*|java)$/;
/** Packages install programs here; anything else (homes, /tmp) is never resolved. */
const PROGRAM_ROOT = /^\/(?:usr|bin|sbin|opt)\//;
const RESCAN_MS = 10 * 60_000;
const FLUSH_MS = 5 * 60_000;

/** Resolves program paths to the dpkg package that installed them, scanning file lists lazily. */
export class DpkgPathIndex {
  readonly #paths: HostPaths;
  readonly #now: () => number;
  readonly #known = new Map<string, string | null>();
  readonly #pending = new Set<string>();
  #status = -1;
  #scannedAt: number | null = null;

  constructor(options: { paths?: HostPaths; now?: () => number } = {}) {
    this.#paths = options.paths ?? REAL_HOST;
    this.#now = options.now ?? Date.now;
  }

  /** The dpkg list name owning `path`, null when no package does, undefined until resolved. */
  lookup(path: string): string | null | undefined {
    const canonical = canonicalPackagePath(path);
    if (this.#known.has(canonical)) return this.#known.get(canonical);
    if (this.#pending.size < 2000) this.#pending.add(canonical);
    return undefined;
  }

  async resolve(): Promise<void> {
    const status = await stat(hostPath(this.#paths, "/var/lib/dpkg/status")).catch(() => null);
    const changed = (status?.mtimeMs ?? 0) !== this.#status;
    if (changed) {
      // Installs and removals change ownership; forget everything once.
      this.#status = status?.mtimeMs ?? 0;
      for (const path of this.#known.keys()) this.#pending.add(path);
      this.#known.clear();
    }
    if (this.#pending.size === 0) return;
    if (!changed && this.#scannedAt !== null && this.#now() - this.#scannedAt < RESCAN_MS) return;
    this.#scannedAt = this.#now();
    const wanted = new Set(this.#pending);
    this.#pending.clear();
    const directory = hostPath(this.#paths, "/var/lib/dpkg/info");
    const lists = (await readdir(directory).catch(() => [] as string[])).filter((name) =>
      name.endsWith(".list"),
    );
    await mapLimit(lists, 4, async (name) => {
      const text = await readFile(`${directory}/${name}`, "utf8").catch(() => "");
      for (const line of text.split("\n")) {
        const path = canonicalPackagePath(line);
        if (wanted.has(path)) this.#known.set(path, name.slice(0, -".list".length));
      }
    });
    for (const path of wanted) if (!this.#known.has(path)) this.#known.set(path, null);
    if (this.#known.size > MAX_KEYS) this.#known.clear();
  }
}

export class SoftwareUsageTracker implements UsageSource {
  readonly #statePath: string;
  readonly #paths: HostPaths;
  readonly #now: () => number;
  readonly #intervalMs: number;
  readonly #onError: (error: unknown) => void;
  readonly #index: DpkgPathIndex;
  #observedSince: number | null = null;
  #lastSeen = new Map<string, number>();
  #running = new Set<string>();
  #timer: NodeJS.Timeout | null = null;
  #sampling = false;
  #dirty = false;
  #flushedAt = 0;

  constructor(options: {
    statePath: string;
    paths?: HostPaths;
    now?: () => number;
    intervalMs?: number;
    onError?: (error: unknown) => void;
  }) {
    this.#statePath = options.statePath;
    this.#paths = options.paths ?? REAL_HOST;
    this.#now = options.now ?? Date.now;
    this.#intervalMs = options.intervalMs ?? 30_000;
    this.#onError = options.onError ?? (() => undefined);
    this.#index = new DpkgPathIndex({ paths: this.#paths, now: this.#now });
  }

  snapshot(): UsageSnapshot {
    return { observedSince: this.#observedSince, lastSeen: this.#lastSeen, running: this.#running };
  }

  async start(): Promise<void> {
    await this.#load();
    this.#observedSince ??= this.#now();
    this.#dirty = true;
    await this.sample().catch(this.#onError);
    this.#timer = setInterval(() => void this.sample().catch(this.#onError), this.#intervalMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#flush().catch(this.#onError);
  }

  /** One pass over /proc; exposed for tests. */
  async sample(): Promise<void> {
    if (this.#sampling) return;
    this.#sampling = true;
    try {
      const proc = hostPath(this.#paths, "/proc");
      const pids = (await readdir(proc).catch(() => [] as string[])).filter((name) =>
        /^\d+$/.test(name),
      );
      const seen = new Set<string>();
      const unresolved: string[] = [];
      const record = (path: string) => {
        const owner = this.#index.lookup(path);
        if (owner) seen.add(`apt:${owner}`);
        else if (owner === undefined) unresolved.push(path);
      };
      await mapLimit(pids, 16, async (pid) => {
        const exe = await readlink(`${proc}/${pid}/exe`)
          .then((target) => target.replace(/ \(deleted\)$/, ""))
          .catch(() => null);
        // Kernel threads have no executable.
        if (!exe) return;
        const cgroup = await readFile(`${proc}/${pid}/cgroup`, "utf8").catch(() => "");
        const snap = snapOfProcess(cgroup.slice(0, 8192), exe);
        if (snap) return void seen.add(`snap:${snap}`);
        const flatpak = flatpakOfProcess(cgroup.slice(0, 8192));
        if (flatpak) return void seen.add(`flatpak:${flatpak}`);
        if (PROGRAM_ROOT.test(exe)) record(exe);
        if (INTERPRETER.test(basename(exe))) {
          const argv = (await readFile(`${proc}/${pid}/cmdline`).catch(() => Buffer.alloc(0)))
            .subarray(0, 4096)
            .toString("utf8")
            .split("\0");
          const script = argv.slice(1).find((arg) => !arg.startsWith("-"));
          if (script && PROGRAM_ROOT.test(script) && !script.includes("/../")) record(script);
        }
      });
      await this.#index.resolve();
      for (const path of unresolved) {
        const owner = this.#index.lookup(path);
        if (owner) seen.add(`apt:${owner}`);
      }
      const now = this.#now();
      for (const key of seen) if (KEY.test(key)) this.#lastSeen.set(key, now);
      if (this.#lastSeen.size > MAX_KEYS) this.#prune();
      this.#running = seen;
      this.#dirty ||= seen.size > 0;
      if (now - this.#flushedAt >= FLUSH_MS) await this.#flush();
    } finally {
      this.#sampling = false;
    }
  }

  #prune(): void {
    const newest = [...this.#lastSeen].sort((a, b) => b[1] - a[1]).slice(0, MAX_KEYS / 2);
    this.#lastSeen = new Map(newest);
  }

  async #load(): Promise<void> {
    const text = await readFile(this.#statePath, "utf8").catch(() => null);
    if (!text || text.length > 4 * 1024 * 1024) return;
    try {
      const state = JSON.parse(text) as {
        version?: unknown;
        observedSince?: unknown;
        lastSeen?: unknown;
      };
      if (state.version !== 1) return;
      const limit = this.#now() + 24 * 60 * 60_000;
      const valid = (value: unknown): value is number =>
        typeof value === "number" && Number.isFinite(value) && value > 0 && value <= limit;
      if (valid(state.observedSince)) this.#observedSince = state.observedSince;
      if (state.lastSeen && typeof state.lastSeen === "object")
        for (const [key, value] of Object.entries(state.lastSeen).slice(0, MAX_KEYS))
          if (KEY.test(key) && valid(value)) this.#lastSeen.set(key, value);
    } catch {
      // A damaged file starts a new record; observation is best-effort.
    }
  }

  async #flush(): Promise<void> {
    if (!this.#dirty) return;
    this.#dirty = false;
    this.#flushedAt = this.#now();
    const temporary = `${this.#statePath}.tmp`;
    await mkdir(dirname(this.#statePath), { recursive: true, mode: 0o700 });
    await writeFile(
      temporary,
      JSON.stringify({
        version: 1,
        observedSince: this.#observedSince,
        lastSeen: Object.fromEntries(this.#lastSeen),
      }),
      { mode: 0o600 },
    );
    await rename(temporary, this.#statePath);
  }
}
