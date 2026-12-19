import { randomUUID } from "node:crypto";
import { AgentClientError, type Actor } from "@everyos/agent-protocol";
import type { Database } from "@everyos/database";
import type { Logger } from "@everyos/logger";
import type {
  SoftwareManager,
  SoftwarePlanRequest,
  UpdateJobAction,
  UpdateJobView,
  UpdatePackageChange,
} from "@everyos/shared";
import { ApiError } from "../../http/errors.ts";
import type { AgentGateway } from "../../services.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import type { NotificationService } from "../notifications/notification-service.ts";
import { toApiError } from "../../http/agent.ts";
import { AptPackageHistory } from "./package-history.ts";

interface Row {
  id: string;
  action: UpdateJobAction;
  manager: SoftwareManager | null;
  packages: string | null;
  package_changes: string | null;
  source: UpdateJobView["source"];
  purge: number;
  status: UpdateJobView["status"];
  username: string | null;
  started_at: number;
  finished_at: number | null;
  upgraded: number | null;
  error: string | null;
  output: string;
}

type StoredPackageChange = UpdatePackageChange & { icon?: string };

/** Output kept per job (the end of apt's output). */
const OUTPUT_BYTES = 64 * 1024;
const HISTORY = 50;
const REMOVAL_ICON_LIMIT = 16;
const SAVED_ICON_LIMIT = 16 * 1024;

function storedChanges(row: Row): StoredPackageChange[] | null {
  if (row.package_changes) return JSON.parse(row.package_changes) as StoredPackageChange[];
  if (row.status === "succeeded" && row.manager === "apt") {
    const history = new AptPackageHistory();
    for (const line of row.output.split("\n")) history.line(line);
    const changes = history.changes();
    if (changes.length) return changes;
  }
  return null;
}

function jobSource(row: Row): UpdateJobView["source"] {
  return (
    row.source ?? (row.output.includes("Reading package lists... (simulated)") ? "simulated" : null)
  );
}

function toView(row: Row): UpdateJobView {
  return {
    id: row.id,
    action: row.action,
    manager: row.manager,
    packages: row.packages ? (JSON.parse(row.packages) as string[]) : null,
    packageChanges: storedChanges(row)?.map(({ icon: _icon, ...change }) => change) ?? null,
    source: jobSource(row),
    purge: row.purge === 1,
    status: row.status,
    username: row.username,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    upgraded: row.upgraded,
    error: row.error,
    output: row.output,
  };
}

export type UpdateJobEvent = { type: "line"; text: string } | { type: "done"; job: UpdateJobView };

/** What a job changes beyond its action: the package manager and a confirmed removal plan. */
export interface UpdateJobOptions {
  manager?: SoftwareManager;
  /** Removal: the request and the digest of the plan the administrator confirmed. */
  removal?: { request: SoftwarePlanRequest; digest: string };
}

/** A stable reason code from an agent failure, e.g. `SOFTWARE_PLAN_CHANGED`. */
export function agentFailureReason(caught: unknown, details: unknown, fallback: string): string {
  const detail = (details as { reason?: string } | undefined)?.reason?.split(":")[0];
  const message =
    caught instanceof AgentClientError ? /^[A-Z][A-Z_]{2,63}\b/.exec(caught.message)?.[0] : null;
  return [detail, message].find((reason) => reason && /^[A-Z_]{1,128}$/.test(reason)) ?? fallback;
}

/**
 * Update manager jobs (docs/updates.md). Refreshes and upgrades run one at a
 * time in the background, independent of the HTTP request that started them;
 * progress is streamed, the outcome is stored, audited and announced in the
 * notification center. Nothing here ever starts on its own.
 */
export class UpdateService {
  readonly #db: Database;
  readonly #agent: AgentGateway;
  readonly #audit: AuditLog;
  readonly #notifications: NotificationService;
  readonly #logger: Logger;
  readonly #now: () => number;
  readonly #onChanged: () => void;
  readonly #listeners = new Map<string, Set<(event: UpdateJobEvent) => void>>();
  #running: { id: string; controller: AbortController } | null = null;

  constructor(deps: {
    db: Database;
    agent: AgentGateway;
    audit: AuditLog;
    notifications: NotificationService;
    logger: Logger;
    now: () => number;
    /** Package lists changed (e.g. refresh the widget topic). */
    onChanged?: () => void;
  }) {
    this.#db = deps.db;
    this.#agent = deps.agent;
    this.#audit = deps.audit;
    this.#notifications = deps.notifications;
    this.#logger = deps.logger.child({ component: "updates" });
    this.#now = deps.now;
    this.#onChanged = deps.onChanged ?? (() => undefined);
    // A restart cannot know how an interrupted apt run ended.
    this.#db.run(
      "UPDATE update_jobs SET status = 'interrupted', finished_at = ? WHERE status = 'running'",
      this.#now(),
    );
  }

  jobs(): UpdateJobView[] {
    return this.#db
      .all<Row>("SELECT * FROM update_jobs ORDER BY started_at DESC, rowid DESC LIMIT ?", HISTORY)
      .map(toView);
  }

  job(id: string): UpdateJobView | null {
    const row = this.#db.get<Row>("SELECT * FROM update_jobs WHERE id = ?", id);
    return row ? toView(row) : null;
  }

  runningJob(): UpdateJobView | null {
    return this.#running ? this.job(this.#running.id) : null;
  }

  packageAt(id: string, index: number) {
    const row = this.#db.get<Row>("SELECT * FROM update_jobs WHERE id = ?", id);
    if (!row?.manager || row.status !== "succeeded") return null;
    const change = storedChanges(row)?.[index];
    return change ? { manager: row.manager, change, source: jobSource(row) } : null;
  }

  /** Live output of a running job; finished jobs end immediately with `done`. */
  subscribe(id: string, listener: (event: UpdateJobEvent) => void): () => void {
    const set = this.#listeners.get(id) ?? new Set();
    set.add(listener);
    this.#listeners.set(id, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.#listeners.delete(id);
    };
  }

  start(
    action: UpdateJobAction,
    packages: string[] | null,
    actor: Actor & { kind: "user" },
    options: UpdateJobOptions = {},
  ): UpdateJobView {
    if (this.#running) throw new ApiError(409, "CONFLICT", "Another update job is running");
    const manager = options.manager ?? (action === "refresh" ? null : "apt");
    if ((action === "remove" || action === "autoremove") !== Boolean(options.removal))
      throw new Error("A removal job needs exactly its confirmed plan");
    const id = randomUUID();
    this.#db.run(
      `INSERT INTO update_jobs(id, action, manager, packages, purge, status, user_id, username, started_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
      id,
      action,
      manager,
      packages ? JSON.stringify(packages) : null,
      options.removal?.request.purge ? 1 : 0,
      actor.userId,
      actor.username,
      this.#now(),
    );
    const controller = new AbortController();
    this.#running = { id, controller };
    void this.#run(id, action, packages, manager, options, actor, controller.signal).finally(() => {
      if (this.#running?.id === id) this.#running = null;
    });
    return this.job(id)!;
  }

  /** Resolves when the job has finished (scheduled tasks wait for their job). */
  wait(id: string, signal?: AbortSignal): Promise<UpdateJobView> {
    return new Promise((resolve) => {
      const unsubscribe = this.subscribe(id, (event) => {
        if (event.type !== "done") return;
        unsubscribe();
        resolve(event.job);
      });
      signal?.addEventListener(
        "abort",
        () => {
          if (this.#running?.id === id) this.#running.controller.abort();
        },
        { once: true },
      );
      // It may already have finished before we subscribed.
      const current = this.job(id);
      if (current && current.status !== "running") {
        unsubscribe();
        resolve(current);
      }
    });
  }

  stop(): void {
    this.#running?.controller.abort();
  }

  async #run(
    id: string,
    action: UpdateJobAction,
    packages: string[] | null,
    manager: SoftwareManager | null,
    options: UpdateJobOptions,
    actor: Actor & { kind: "user" },
    signal: AbortSignal,
  ): Promise<void> {
    let output = "";
    const aptHistory = manager === "apt" ? new AptPackageHistory() : null;
    const append = (text: string) => {
      aptHistory?.line(text);
      output += `${text}\n`;
      if (output.length > OUTPUT_BYTES * 2) output = output.slice(-OUTPUT_BYTES);
      this.#emit(id, { type: "line", text });
    };
    let ok = false;
    let upgraded: number | null = null;
    let error: string | null = null;
    let source: UpdateJobView["source"] = null;
    let changes: UpdatePackageChange[] | null = null;
    let icons = new Map<string, string>();
    try {
      if (action === "refresh") {
        const result = await this.#agent.call("apt.refresh", {}, actor, { signal });
        source = result.source;
        for (const line of result.output.split("\n").filter(Boolean)) append(line);
        ok = result.ok;
        if (!ok) error = result.busy ? "busy" : "apt-failed";
        if (!signal.aborted) await this.#checkSoftware(actor, signal, append);
      } else if (options.removal || manager === "snap" || manager === "flatpak") {
        if (options.removal && manager && packages)
          icons = await this.#removalIcons(manager, packages, actor, signal);
        const params = options.removal
          ? { action: "remove" as const, ...options.removal }
          : {
              action: "upgrade" as const,
              upgrade: { manager: manager as "snap" | "flatpak", ids: packages ?? [] },
            };
        for await (const event of this.#agent.stream("software.apply", params, actor, {
          signal,
        })) {
          if (event.type === "line") append(event.text);
          else {
            ok = event.ok;
            upgraded = event.changed;
            changes = event.changes ?? null;
            source = event.source ?? null;
            if (!ok)
              error = event.busy ? "busy" : manager === "apt" ? "apt-failed" : "package-failed";
          }
        }
      } else {
        for await (const event of this.#agent.stream("apt.upgrade", { packages }, actor, {
          signal,
        })) {
          if (event.type === "line") append(event.text);
          else {
            ok = event.ok;
            upgraded = event.upgraded;
            source = event.source ?? null;
            if (!ok) error = event.busy ? "busy" : "apt-failed";
          }
        }
      }
    } catch (caught) {
      const failure = toApiError(caught);
      error = agentFailureReason(caught, failure.details, failure.code);
      append(`Error: ${error}. ${failure.message}`);
      this.#logger.warn("Update job failed", { id, action, code: failure.code, reason: error });
    }
    if (!ok && !error) {
      error = signal.aborted ? "interrupted" : "AGENT_INVALID_RESPONSE";
      append(`Error: ${error}`);
    }
    if (!ok && !output.trim()) append(`Error: ${error}`);
    const recorded = ok ? (changes ?? aptHistory?.changes()) : undefined;
    const packageChanges = recorded?.map((change): StoredPackageChange => {
      const icon = icons.get(change.id);
      return icon ? { ...change, icon } : change;
    });
    this.#db.run(
      `UPDATE update_jobs
       SET status = ?, finished_at = ?, upgraded = ?, error = ?, output = ?, package_changes = ?, source = ?
       WHERE id = ?`,
      ok ? "succeeded" : signal.aborted ? "interrupted" : "failed",
      this.#now(),
      upgraded,
      error,
      output.slice(-OUTPUT_BYTES),
      packageChanges ? JSON.stringify(packageChanges) : null,
      source,
      id,
    );
    this.#audit.record({
      action: `updates.${action}`,
      outcome: ok ? "success" : "failure",
      actor: { userId: actor.userId, username: actor.username },
      ip: actor.ip ?? null,
      target: packages
        ? packages.join(" ").slice(0, 512)
        : action === "upgrade"
          ? "all"
          : action === "autoremove"
            ? "unused"
            : "lists",
      details: {
        jobId: id,
        ...(manager ? { manager } : {}),
        ...(options.removal?.request.purge ? { purge: true } : {}),
        ...(upgraded !== null ? { upgraded } : {}),
        ...(error ? { reason: error } : {}),
      },
    });
    if (action === "remove" || action === "autoremove")
      this.#notifications.publish(
        ok
          ? {
              kind: "software-removed",
              severity: "success",
              key: id,
              params: { count: upgraded ?? 0 },
            }
          : {
              kind: "software-remove-failed",
              severity: "critical",
              key: id,
              params: { reason: error ?? "failed" },
            },
      );
    if (action === "upgrade")
      this.#notifications.publish(
        ok
          ? {
              kind: "updates-installed",
              severity: "success",
              key: id,
              params: { count: upgraded ?? 0 },
            }
          : {
              kind: "updates-failed",
              severity: "critical",
              key: id,
              params: { reason: error ?? "failed" },
            },
      );
    this.#onChanged();
    if (this.#running?.id === id) this.#running = null;
    this.#emit(id, { type: "done", job: this.job(id)! });
  }

  /** Capture small icons before the package manager removes its exported assets. */
  async #removalIcons(
    manager: SoftwareManager,
    packages: string[],
    actor: Actor & { kind: "user" },
    signal: AbortSignal,
  ): Promise<Map<string, string>> {
    const iconRequests = packages.slice(0, REMOVAL_ICON_LIMIT).map(async (id) => {
      const icon = await this.#agent
        .call("software.historyMetadata", { manager, id, kind: "icon", version: null }, actor, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
        })
        .catch(() => null);
      return [id, icon] as const;
    });
    const icons = new Map<string, string>();
    for (const [id, icon] of await Promise.all(iconRequests))
      if (icon && icon.length <= SAVED_ICON_LIMIT) icons.set(id, icon);
    return icons;
  }

  /** Snap and Flatpak update checks ride along with a list refresh; they never fail it. */
  async #checkSoftware(
    actor: Actor & { kind: "user" },
    signal: AbortSignal,
    append: (text: string) => void,
  ): Promise<void> {
    try {
      const result = await this.#agent.call("software.check", {}, actor, { signal });
      for (const entry of result.managers)
        append(
          entry.ok
            ? `${entry.manager}: ${entry.updates} update(s) available`
            : `${entry.manager}: the update check failed`,
        );
    } catch (caught) {
      const failure = toApiError(caught);
      append(
        `Snap/Flatpak update check skipped: ${agentFailureReason(caught, failure.details, failure.code)}`,
      );
    }
  }

  #emit(id: string, event: UpdateJobEvent): void {
    for (const listener of this.#listeners.get(id) ?? []) {
      try {
        listener(event);
      } catch (error) {
        this.#logger.error("Update listener failed", { error });
      }
    }
  }
}
