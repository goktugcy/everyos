import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Database } from "@everyos/database";
import type { Logger } from "@everyos/logger";
import type { SecretBox } from "@everyos/security";
import {
  EVERYOS_VERSION,
  releaseChannel,
  type DiagnosticFeedbackPreview,
  type DiagnosticsSettings,
  type ReleaseJob,
} from "@everyos/shared";
import {
  type DiagnosticsBrowserEventSchema,
  type DiagnosticsFeedbackDraftSchema,
  DiagnosticsFeedbackSchema,
  DiagnosticsReportSchema,
} from "@everyos/shared/schemas";
import type { z } from "zod";
import { ApiError } from "../../http/errors.ts";
import { openDiagnosticsStore } from "./store.ts";

const COLLECTOR = "https://diagnostics.everyos.net";
const HOUR = 3_600_000;
const QUEUE_AGE = 7 * 24 * HOUR;
type Report = z.infer<typeof DiagnosticsReportSchema>;
type Event = Report["events"][number];
type FeedbackDraft = z.infer<typeof DiagnosticsFeedbackDraftSchema>;
type BrowserEvent = z.infer<typeof DiagnosticsBrowserEventSchema>;
interface Preference {
  enabled: 0 | 1 | null;
  changed_at: number | null;
  changed_by: string | null;
  installation: string | null;
  sealed_credential: string | null;
}
interface QueuedEvent {
  fingerprint: string;
  event: string;
  count: number;
  first_at: number;
  last_at: number;
}
interface Preview extends DiagnosticFeedbackPreview {
  user: string;
  installation: string;
  expire: number;
  sending: boolean;
}

const apiFrames = (stack?: string): string[] => {
  const call = stack
    ?.split("\n")
    .slice(1)
    .join("\n")
    .match(/[/\\]server\.mjs:([1-9]\d{0,7}):([0-9]{1,8})\b/);
  return call ? [`api.mjs:${call[1]}:${call[2]}`] : [];
};

function osVersion(): Report["os"] {
  try {
    const os = readFileSync("/etc/os-release", "utf8");
    const possibleId = /^ID="?([a-z]+)"?$/m.exec(os)?.[1];
    const id =
      possibleId === "debian" || possibleId === "ubuntu" || possibleId === "raspbian"
        ? possibleId
        : "other";
    const major = /^VERSION_ID="?([0-9]{1,4})(?:[."\n]|$)/m.exec(os)?.[1];
    return { id, major: major === undefined ? null : Number(major) };
  } catch {
    return { id: "other", major: null };
  }
}

interface DiagnosticDependencies {
  available?: boolean;
  dataDir: string;
  secrets: SecretBox;
  logger: Logger;
  now: () => number;
  fetcher?: typeof fetch;
}

export class DiagnosticsService {
  readonly #deps: DiagnosticDependencies;
  #database?: Database;
  #timer: NodeJS.Timeout | undefined;
  #upload: AbortController | undefined;
  #forgetting = false;
  #previews = new Map<string, Preview>();

  constructor(deps: DiagnosticDependencies) {
    this.#deps = deps;
  }

  get available() {
    return this.#deps.available !== false;
  }

  start() {
    if (!this.available) return;
    this.#timer ??= setInterval(() => void this.flush(), 6 * HOUR);
    this.#timer.unref();
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#upload?.abort();
    this.#database?.close();
  }

  get #db() {
    return (this.#database ??= openDiagnosticsStore(this.#deps.dataDir));
  }

  #preference() {
    return this.#db.get<Preference>("SELECT * FROM preference WHERE id = 1")!;
  }

  settings(admin: boolean): DiagnosticsSettings {
    const preference = this.#preference();
    return {
      state: preference.enabled === null ? "pending" : preference.enabled ? "enabled" : "disabled",
      changedAt: admin ? preference.changed_at : null,
      changedBy: admin ? preference.changed_by : null,
      installation: admin ? preference.installation : null,
      reports: admin
        ? this.#db.all<{ sentAt: number; payload: string }>(
            "SELECT sent_at AS sentAt, payload FROM sent ORDER BY sequence DESC LIMIT 20",
          )
        : [],
    };
  }

  setConsent(enabled: boolean, username: string, prompt = false) {
    if (!this.available) return false;
    const before = this.#preference();
    if (prompt && before.enabled !== null) return false;
    if (before.enabled === Number(enabled)) return false;
    this.#db.transaction(() => {
      this.#db.run(
        "UPDATE preference SET enabled = ?, changed_at = ?, changed_by = ? WHERE id = 1",
        Number(enabled),
        this.#deps.now(),
        username,
      );
      if (enabled) this.#identity();
      else this.#clearQueue();
    });
    if (!enabled) this.#upload?.abort();
    return true;
  }

  #identity() {
    const preference = this.#preference();
    if (preference.installation && preference.sealed_credential)
      return {
        id: preference.installation,
        credential: this.#deps.secrets.open(
          preference.sealed_credential,
          `diagnostics:${preference.installation}`,
        ),
      };
    const id = randomBytes(16).toString("base64url");
    const credential = randomBytes(32).toString("base64url");
    this.#db.run(
      "UPDATE preference SET installation = ?, sealed_credential = ? WHERE id = 1",
      id,
      this.#deps.secrets.seal(credential, `diagnostics:${id}`),
    );
    return { id, credential };
  }

  #clearQueue() {
    this.#db.exec("DELETE FROM queued; DELETE FROM outbox;");
  }

  #record(event: Event, fingerprint: string, now: number) {
    this.#db.run("DELETE FROM queued WHERE last_at < ?", now - QUEUE_AGE);
    this.#db.run(
      `INSERT INTO queued (fingerprint, version, event, count, first_at, last_at)
       SELECT ?, ?, ?, 1, ?, ?
       WHERE (SELECT COUNT(*) FROM queued) < 500 OR EXISTS (SELECT 1 FROM queued WHERE fingerprint = ?)
       ON CONFLICT(fingerprint) DO UPDATE SET count = MIN(1000000, count + 1), last_at = excluded.last_at`,
      fingerprint,
      EVERYOS_VERSION,
      JSON.stringify(event),
      now,
      now,
      fingerprint,
    );
  }

  recordError(
    component: "api" | "agent" | "web",
    operation: string,
    code: string,
    frames: string[] = [],
  ) {
    if (!this.available) return;
    try {
      if (!this.#preference().enabled || this.#forgetting) return;
      const now = this.#deps.now();
      const hour = now - (now % HOUR);
      const event: Event = {
        kind: "error",
        component,
        operation,
        code,
        frames,
        first: hour,
        last: hour,
        count: 1,
      };
      this.#record(
        event,
        JSON.stringify([EVERYOS_VERSION, component, operation, code, frames]),
        now,
      );
    } catch {
      this.#deps.logger.warn("Diagnostic event could not be recorded", { component });
    }
  }

  recordUnexpected(error: Error) {
    this.recordError("api", "request", "INTERNAL_ERROR", apiFrames(error.stack));
  }

  recordBrowser(input: BrowserEvent) {
    this.recordError("web", input.kind, "WEB_UNHANDLED_ERROR", input.frame ? [input.frame] : []);
  }

  recordUpdate(job: ReleaseJob | null) {
    if (
      !this.available ||
      !job ||
      job.finishedAt === null ||
      !["succeeded", "rolled-back", "failed"].includes(job.state)
    )
      return;
    try {
      const preference = this.#preference();
      if (
        !preference.enabled ||
        !preference.changed_at ||
        job.finishedAt < preference.changed_at ||
        this.#forgetting
      )
        return;
      const now = this.#deps.now();
      const code =
        job.state === "succeeded"
          ? null
          : job.error === "service-health-failed"
            ? "SERVICE_HEALTH_FAILED"
            : job.error === "beta-unavailable"
              ? "BETA_UNAVAILABLE"
              : "UPDATE_FAILED";
      const event: Event = {
        kind: "update",
        attempt: job.id,
        from: job.previousVersion,
        to: job.version,
        outcome: job.state === "succeeded" || job.state === "rolled-back" ? job.state : "failed",
        code,
      };
      const inserted = this.#db.transaction(() => {
        this.#db.run("DELETE FROM update_attempts WHERE at < ?", now - QUEUE_AGE);
        if (
          !this.#db.run("INSERT OR IGNORE INTO update_attempts VALUES (?, ?)", job.id, now).changes
        )
          return false;
        this.#record(event, job.id, now);
        return true;
      });
      if (inserted) void this.flush();
    } catch {
      this.#deps.logger.warn("Diagnostic update outcome could not be recorded");
    }
  }

  async #send(
    path: "reports" | "feedback" | "forget",
    payload: string,
    credential: string,
    signal?: AbortSignal,
  ) {
    const timeout = AbortSignal.timeout(10_000);
    const response = await (this.#deps.fetcher ?? fetch)(`${COLLECTOR}/v1/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      body: payload,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
    });
    await response.body?.cancel();
    if (response.status !== 204) throw new Error("The collector did not acknowledge the request");
  }

  #prepareReport(installation: string) {
    const now = this.#deps.now();
    return this.#db.transaction(() => {
      this.#db.run("DELETE FROM queued WHERE last_at < ?", now - QUEUE_AGE);
      this.#db.run("DELETE FROM outbox WHERE created_at < ?", now - QUEUE_AGE);
      const pending = this.#db.get<{ payload: string }>("SELECT payload FROM outbox WHERE id = 1");
      if (pending) return pending.payload;
      const oldest = this.#db.get<{ version: string }>(
        "SELECT version FROM queued ORDER BY first_at LIMIT 1",
      );
      if (!oldest) return null;
      const rows = this.#db.all<QueuedEvent>(
        "SELECT fingerprint, event, count, first_at, last_at FROM queued WHERE version = ? ORDER BY first_at LIMIT 50",
        oldest.version,
      );
      const events = rows.map(({ event, count, first_at, last_at }) => {
        const value = JSON.parse(event) as Event;
        return value.kind === "error"
          ? {
              ...value,
              count,
              first: first_at - (first_at % HOUR),
              last: last_at - (last_at % HOUR),
            }
          : value;
      });
      const payload = JSON.stringify(
        DiagnosticsReportSchema.parse({
          schema: 1,
          installation,
          id: randomUUID(),
          version: oldest.version,
          channel: releaseChannel(oldest.version),
          arch: process.arch === "arm64" ? "arm64" : "amd64",
          os: osVersion(),
          events,
        }),
      );
      this.#db.run("INSERT INTO outbox VALUES (1, ?, ?)", payload, now);
      for (const row of rows)
        this.#db.run("DELETE FROM queued WHERE fingerprint = ?", row.fingerprint);
      return payload;
    });
  }

  async flush() {
    if (!this.available || this.#upload || this.#forgetting) return;
    const cancel = new AbortController();
    this.#upload = cancel;
    try {
      if (!this.#preference().enabled) return;
      const { id, credential } = this.#identity();
      const payload = this.#prepareReport(id);
      if (!payload) return;
      await this.#send("reports", payload, credential, cancel.signal);
      if (cancel.signal.aborted) return;
      this.#db.transaction(() => {
        this.#db.run(
          "INSERT INTO sent (sent_at, payload) VALUES (?, ?)",
          this.#deps.now(),
          payload,
        );
        this.#db.run("DELETE FROM outbox WHERE payload = ?", payload);
        this.#db.run(
          "DELETE FROM sent WHERE sequence NOT IN (SELECT sequence FROM sent ORDER BY sequence DESC LIMIT 20)",
        );
      });
    } catch {
      if (!cancel.signal.aborted) this.#deps.logger.info("Diagnostic upload deferred");
    } finally {
      this.#upload = undefined;
    }
  }

  previewFeedback(draft: FeedbackDraft, user: string): DiagnosticFeedbackPreview {
    if (this.#forgetting) throw new ApiError(409, "CONFLICT", "Diagnostic deletion is in progress");
    const { id: installation } = this.#identity();
    const id = randomUUID();
    const codes: string[] = [];
    if (draft.includeCodes) {
      const rows = this.#db.all<{ code: string }>(
        `SELECT DISTINCT json_extract(event, '$.code') AS code FROM queued
         WHERE json_extract(event, '$.kind') = 'error' ORDER BY last_at DESC LIMIT 10`,
      );
      codes.push(...rows.map(({ code }) => code));
    }
    const payload = JSON.stringify(
      DiagnosticsFeedbackSchema.parse({
        schema: 1,
        installation,
        id,
        version: EVERYOS_VERSION,
        channel: releaseChannel(EVERYOS_VERSION),
        text: draft.text,
        category: draft.category,
        codes,
      }),
    );
    const now = this.#deps.now();
    for (const [key, value] of this.#previews) if (value.expire <= now) this.#previews.delete(key);
    if (this.#previews.size >= 20) this.#previews.delete(this.#previews.keys().next().value!);
    this.#previews.set(id, {
      id,
      payload,
      user,
      installation,
      expire: now + 10 * 60_000,
      sending: false,
    });
    return { id, payload };
  }

  async sendFeedback(id: string, user: string) {
    const preview = this.#previews.get(id);
    if (
      !preview ||
      preview.user !== user ||
      preview.expire <= this.#deps.now() ||
      preview.sending ||
      this.#forgetting ||
      this.#preference().installation !== preview.installation
    )
      throw new ApiError(409, "CONFLICT", "Feedback must be previewed again");
    preview.sending = true;
    try {
      await this.#send("feedback", preview.payload, this.#identity().credential);
      this.#previews.delete(id);
    } catch {
      throw new ApiError(503, "INTERNAL_ERROR", "The diagnostics collector is unavailable");
    } finally {
      preview.sending = false;
    }
  }

  async forget() {
    if (this.#forgetting) throw new ApiError(409, "CONFLICT", "Diagnostic deletion is in progress");
    this.#forgetting = true;
    this.#upload?.abort();
    try {
      const preference = this.#preference();
      if (preference.installation) {
        const { id, credential } = this.#identity();
        await this.#send("forget", JSON.stringify({ schema: 1, installation: id }), credential);
      }
      this.#db.transaction(() => {
        this.#clearQueue();
        this.#db.exec(
          "DELETE FROM sent; UPDATE preference SET installation = NULL, sealed_credential = NULL WHERE id = 1;",
        );
        if (this.#preference().enabled) this.#identity();
      });
      this.#previews.clear();
    } catch {
      throw new ApiError(
        503,
        "INTERNAL_ERROR",
        "The diagnostics collector did not confirm deletion",
      );
    } finally {
      this.#forgetting = false;
    }
  }
}
