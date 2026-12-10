import type { Actor } from "@everyos/agent-protocol";
import type { Logger } from "@everyos/logger";
import { compareVersions } from "@everyos/release";
import type { ReleaseJob, SelfUpdateStatus } from "@everyos/shared";
import type { AgentGateway } from "../../services.ts";
import type { NotificationService } from "./notification-service.ts";

const ACTOR: Actor = { kind: "system", component: "release-monitor" };
const CHECK_INTERVAL_MS = 5 * 60_000;
const RETRY_INTERVAL_MS = 15 * 60_000;

/** Reads the agent's verified release status. It never queues or installs an update. */
export class ReleaseMonitor {
  readonly #agent: AgentGateway;
  readonly #notifications: NotificationService;
  readonly #logger: Logger;
  readonly #onUpdate: ((job: ReleaseJob | null) => void) | undefined;
  readonly #now: () => number;
  readonly #controller = new AbortController();
  #timer: NodeJS.Timeout | null = null;
  #running: Promise<void> | null = null;
  #nextRemoteAt = 0;
  #latest: SelfUpdateStatus | null = null;
  #snapshot = "";
  readonly #listeners = new Set<(status: SelfUpdateStatus) => void>();

  constructor(deps: {
    agent: AgentGateway;
    notifications: NotificationService;
    logger: Logger;
    now: () => number;
    onUpdate?: (job: ReleaseJob | null) => void;
  }) {
    this.#agent = deps.agent;
    this.#notifications = deps.notifications;
    this.#logger = deps.logger.child({ component: "release-monitor" });
    this.#now = deps.now;
    this.#onUpdate = deps.onUpdate;
  }

  start(firstDelayMs = 20_000): void {
    if (this.#timer || this.#controller.signal.aborted) return;
    const loop = (delay: number) => {
      this.#timer = setTimeout(() => {
        void this.check().finally(() => {
          if (!this.#controller.signal.aborted) loop(60_000);
        });
      }, delay);
      this.#timer.unref();
    };
    loop(firstDelayMs);
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#controller.abort();
    this.#listeners.clear();
    this.#latest = null;
  }

  /** Replays the verified snapshot, then publishes changes to authorized event streams. */
  subscribe(listener: (status: SelfUpdateStatus) => void): () => void {
    if (this.#controller.signal.aborted) return () => undefined;
    this.#listeners.add(listener);
    if (this.#latest) listener(this.#latest);
    return () => this.#listeners.delete(listener);
  }

  /** Manual About checks and background checks share the same durable notification condition. */
  observe(status: SelfUpdateStatus): void {
    if (this.#controller.signal.aborted) return;
    const snapshot = JSON.stringify(status);
    if (snapshot !== this.#snapshot) {
      this.#snapshot = snapshot;
      this.#latest = status;
      for (const listener of this.#listeners) {
        try {
          listener(status);
        } catch (error) {
          this.#logger.warn("Release status listener failed", { error });
        }
      }
    }
    const available =
      status.configured &&
      status.reason === null &&
      status.architecture !== null &&
      status.available &&
      compareVersions(status.available.version, status.installedVersion) > 0
        ? status.available
        : null;
    const active = new Set<string>();
    if (available) {
      this.#notifications.raise({
        kind: "everyos-update-available",
        severity: "warning",
        key: available.version,
        params: { version: available.version, installedVersion: status.installedVersion },
      });
      active.add(`everyos-update-available:${available.version}`);
    }
    const beta = status.betaEnabled ? status.betaAvailable : null;
    if (beta) {
      this.#notifications.raise({
        kind: "release-beta-available",
        severity: "info",
        key: beta.version,
        params: { version: beta.version, installedVersion: status.installedVersion },
      });
      active.add(`release-beta-available:${beta.version}`);
    }
    this.#onUpdate?.(status.job);
    this.#notifications.resolveMissing(
      ["everyos-update-available", "release-beta-available"],
      active,
    );
  }

  check(): Promise<void> {
    if (this.#controller.signal.aborted) return Promise.resolve();
    this.#running ??= this.#check()
      .catch((error: unknown) => {
        this.#logger.warn("Release notification check failed", { error });
      })
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #check(): Promise<void> {
    if (this.#agent.state !== "connected") return;
    const signal = AbortSignal.any([this.#controller.signal, AbortSignal.timeout(120_000)]);
    let status = await this.#agent.call("release.status", {}, ACTOR, { signal });
    if (
      status.configured &&
      status.reason === null &&
      status.architecture !== null &&
      this.#now() >= this.#nextRemoteAt &&
      (status.checkedAt === null || this.#now() - status.checkedAt >= CHECK_INTERVAL_MS)
    ) {
      this.#nextRemoteAt = this.#now() + RETRY_INTERVAL_MS;
      try {
        status = await this.#agent.call("release.check", {}, ACTOR, { signal });
        this.#nextRemoteAt = this.#now() + CHECK_INTERVAL_MS;
      } catch (error) {
        this.#logger.warn("Remote release check failed; retaining verified cached status", {
          error,
        });
      }
    }
    this.observe(status);
  }
}
