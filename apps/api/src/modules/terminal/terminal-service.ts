import { randomUUID } from "node:crypto";
import { AgentClientError, type Actor } from "@everyos/agent-protocol";
import type { Logger } from "@everyos/logger";
import {
  TERMINAL_LOCKED_CLOSE,
  TERMINAL_DIRECTORY_UNAVAILABLE,
  type Role,
  type TerminalServerMessage,
  type TerminalSessionView,
  type TerminalStatus,
} from "@everyos/shared";
import { TerminalClientMessageSchema } from "@everyos/shared/schemas";
import type { WebSocket } from "ws";
import type { AuditLog } from "../audit/audit-log.ts";
import type { AgentGateway } from "../../services.ts";

/** Who is connecting, as established by the upgrade check. */
export interface TerminalViewer {
  userId: string;
  username: string;
  role: Role;
  /** Browser session; access is re-checked against it while connected. */
  sessionId: string;
  ip: string;
}

export type TerminalAccess = "allowed" | "locked" | "revoked";
type TerminalDirectory = { directory: string } | { personalPath: string };

interface Session {
  id: string;
  owner: TerminalViewer;
  account: string;
  shell: string;
  startedAt: number;
  lastInputAt: number;
  socket: WebSocket | null;
  scrollback: Buffer[];
  scrollbackBytes: number;
  outputBytes: number;
  controller: AbortController;
  graceTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  ended: boolean;
  ready: boolean;
  suspended: boolean;
}

export interface TerminalLimits {
  /** No keystrokes for this long ends the session. */
  idleMs: number;
  /** A disconnected browser can reattach within this window. */
  graceMs: number;
  perUser: number;
  total: number;
  scrollbackBytes: number;
}

export const DEFAULT_TERMINAL_LIMITS: TerminalLimits = {
  idleMs: 30 * 60_000,
  graceMs: 60_000,
  perUser: 4,
  total: 12,
  scrollbackBytes: 256 * 1024,
};

/** WebSocket close codes (4000–4999 are application defined). */
export const TERMINAL_CLOSE = {
  disabled: 4403,
  notFound: 4404,
  directory: 4410,
  limit: 4429,
  replaced: 4409,
  ended: 4000,
} as const;

/**
 * Browser terminal sessions (docs/terminal.md). The API keeps sessions alive
 * across short disconnects (scrollback is replayed on reattach), ends them
 * after idle time or when access is revoked, and audits opening and closing.
 * The shell itself runs in the agent, as the account the agent is configured
 * for.
 */
export class TerminalService {
  readonly #agent: AgentGateway;
  readonly #logger: Logger;
  readonly #audit: AuditLog;
  readonly #now: () => number;
  readonly #limits: TerminalLimits;
  readonly #sessions = new Map<string, Session>();

  constructor(deps: {
    agent: AgentGateway;
    logger: Logger;
    audit: AuditLog;
    now: () => number;
    limits?: Partial<TerminalLimits>;
  }) {
    this.#agent = deps.agent;
    this.#logger = deps.logger.child({ component: "terminal" });
    this.#audit = deps.audit;
    this.#now = deps.now;
    this.#limits = { ...DEFAULT_TERMINAL_LIMITS, ...deps.limits };
  }

  async status(viewer: TerminalViewer): Promise<TerminalStatus> {
    return this.#agent.call("terminal.status", {}, this.#actor(viewer));
  }

  sessions(userId?: string): TerminalSessionView[] {
    return [...this.#sessions.values()]
      .filter((s) => !s.ended && (userId === undefined || s.owner.userId === userId))
      .map((s) => ({
        id: s.id,
        userId: s.owner.userId,
        username: s.owner.username,
        account: s.account,
        startedAt: s.startedAt,
        lastInputAt: s.lastInputAt,
        attached: s.socket !== null,
      }));
  }

  /** Attaches a browser to a new or (`resume`) existing session of the same user. */
  async connect(
    socket: WebSocket,
    viewer: TerminalViewer,
    options: {
      resume?: string | undefined;
      offset?: number | undefined;
      cols: number;
      rows: number;
      checkAccess?: () => TerminalAccess;
      resolveDirectory?: () => Promise<TerminalDirectory>;
    },
  ): Promise<void> {
    if (options.resume) {
      const session = this.#sessions.get(options.resume);
      if (
        !session ||
        session.ended ||
        session.owner.userId !== viewer.userId ||
        (session.suspended && session.owner.sessionId !== viewer.sessionId)
      ) {
        socket.close(TERMINAL_CLOSE.notFound, "session not found");
        return;
      }
      session.owner = viewer;
      this.#attach(session, socket, true, options.offset);
      this.#resize(session, options.cols, options.rows);
      return;
    }
    const mine = this.sessions(viewer.userId).length;
    if (mine >= this.#limits.perUser || this.sessions().length >= this.#limits.total) {
      socket.close(TERMINAL_CLOSE.limit, "too many sessions");
      return;
    }
    const status = await this.status(viewer).catch(() => null);
    // Status awaits the agent: the browser can leave and other openings can
    // consume the quota or the session can lose access before it returns.
    if (socket.readyState !== 1) return;
    const access = options.checkAccess?.() ?? "allowed";
    if (access !== "allowed") {
      if (access === "locked") socket.close(TERMINAL_LOCKED_CLOSE, "session locked");
      else socket.close(TERMINAL_CLOSE.disabled, "access revoked");
      return;
    }
    if (!status?.enabled) {
      socket.close(TERMINAL_CLOSE.disabled, status?.reason ?? "agent unavailable");
      return;
    }
    let directory: TerminalDirectory | undefined;
    if (options.resolveDirectory) {
      try {
        directory = await options.resolveDirectory();
      } catch {
        if (socket.readyState === 1)
          socket.close(TERMINAL_CLOSE.directory, "directory unavailable");
        return;
      }
      if (socket.readyState !== 1) return;
      const current = options.checkAccess?.() ?? "allowed";
      if (current !== "allowed") {
        if (current === "locked") socket.close(TERMINAL_LOCKED_CLOSE, "session locked");
        else socket.close(TERMINAL_CLOSE.disabled, "access revoked");
        return;
      }
    }
    if (
      this.sessions(viewer.userId).length >= this.#limits.perUser ||
      this.sessions().length >= this.#limits.total
    ) {
      socket.close(TERMINAL_CLOSE.limit, "too many sessions");
      return;
    }
    const session: Session = {
      id: randomUUID(),
      owner: viewer,
      account: status.user,
      shell: status.shell,
      startedAt: this.#now(),
      lastInputAt: this.#now(),
      socket: null,
      scrollback: [],
      scrollbackBytes: 0,
      outputBytes: 0,
      controller: new AbortController(),
      graceTimer: null,
      idleTimer: null,
      ended: false,
      ready: false,
      suspended: false,
    };
    this.#sessions.set(session.id, session);
    this.#audit.record({
      action: "terminal.open",
      outcome: "success",
      actor: { userId: viewer.userId, username: viewer.username },
      ip: viewer.ip,
      target: session.account,
      details: { sessionId: session.id },
    });
    void this.#run(session, options.cols, options.rows, directory);
    this.#attach(session, socket, false);
  }

  /** Ends a session (its owner, an administrator, or the server). */
  terminate(
    id: string,
    reason: "closed" | "idle" | "revoked" | "error",
    by?: TerminalViewer,
  ): boolean {
    const session = this.#sessions.get(id);
    if (!session || session.ended) return false;
    this.#end(session, reason, null, by);
    return true;
  }

  /** Disconnects this browser session immediately when the API locks it. */
  suspend(browserSessionId: string): void {
    for (const session of this.#sessions.values()) {
      if (session.owner.sessionId === browserSessionId) this.#suspend(session);
    }
  }

  revalidate(checkAccess: (viewer: TerminalViewer) => TerminalAccess): void {
    for (const session of this.#sessions.values()) {
      const access = checkAccess(session.owner);
      if (access === "revoked") this.#end(session, "revoked", null);
      else if (access === "locked") this.#suspend(session);
    }
  }

  stop(): void {
    for (const session of this.#sessions.values()) this.#end(session, "closed", null);
  }

  #suspend(session: Session): void {
    if (session.suspended) return;
    session.suspended = true;
    if (session.graceTimer) clearTimeout(session.graceTimer);
    session.graceTimer = null;
    const socket = session.socket;
    session.socket = null;
    socket?.close(TERMINAL_LOCKED_CLOSE, "session locked");
    // A shell that has not sent its ID cannot be reattached by the browser.
    if (!session.ready) this.#end(session, "closed", null);
  }

  async #run(
    session: Session,
    cols: number,
    rows: number,
    directory?: TerminalDirectory,
  ): Promise<void> {
    let code: number | null = null;
    try {
      for await (const event of this.#agent.stream(
        "terminal.open",
        { sessionId: session.id, cols, rows, ...directory },
        this.#actor(session.owner),
        { signal: session.controller.signal },
      )) {
        if (event.type === "started") {
          session.account = event.user;
          session.shell = event.shell;
          session.ready = true;
          this.#ready(session, false);
        } else if (event.type === "output")
          this.#output(session, Buffer.from(event.data, "base64"));
        else if (event.type === "exit") code = event.code;
      }
      this.#end(session, "exited", code);
    } catch (error) {
      if (!session.ended) {
        if (error instanceof AgentClientError && error.message === TERMINAL_DIRECTORY_UNAVAILABLE) {
          this.#end(session, "directory", null);
          return;
        }
        this.#logger.warn("Terminal stream ended with an error", { sessionId: session.id, error });
        this.#end(session, "error", null);
      }
    }
  }

  #attach(session: Session, socket: WebSocket, resumed: boolean, offset?: number): void {
    session.suspended = false;
    if (session.graceTimer) clearTimeout(session.graceTimer);
    session.graceTimer = null;
    // One browser per session: a newer tab takes over.
    if (session.socket && session.socket !== socket)
      session.socket.close(TERMINAL_CLOSE.replaced, "opened elsewhere");
    session.socket = socket;
    const firstByte = session.outputBytes - session.scrollbackBytes;
    const replayFrom =
      offset !== undefined && offset >= firstByte && offset <= session.outputBytes
        ? offset
        : firstByte;
    if (session.ready) this.#ready(session, resumed, replayFrom);
    let skip = replayFrom - firstByte;
    for (const chunk of session.scrollback) {
      if (skip < chunk.length) socket.send(chunk.subarray(skip), { binary: true });
      skip = Math.max(0, skip - chunk.length);
    }
    this.#touch(session);

    socket.on("message", (data, binary) => {
      if (session.ended || !session.ready || session.socket !== socket) return;
      const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      if (binary) {
        this.#touch(session);
        this.#agent
          .call(
            "terminal.input",
            { sessionId: session.id, data: buffer.subarray(0, 64 * 1024).toString("base64") },
            this.#actor(session.owner),
          )
          .catch(() => undefined);
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(buffer.toString("utf8"));
      } catch {
        return;
      }
      const parsed = TerminalClientMessageSchema.safeParse(message);
      if (parsed.success) this.#resize(session, parsed.data.cols, parsed.data.rows);
    });
    socket.on("close", (code: number) => {
      if (session.socket !== socket) return;
      session.socket = null;
      if (session.ended) return;
      // An unannounced session has no browser-held ID and cannot be resumed after disconnect.
      if (code === TERMINAL_CLOSE.ended || !session.ready) {
        this.#end(session, "closed", null);
        return;
      }
      session.graceTimer = setTimeout(
        () => this.#end(session, "closed", null),
        this.#limits.graceMs,
      );
      session.graceTimer.unref();
    });
  }

  #ready(session: Session, resumed: boolean, replayFrom = 0): void {
    this.#send(session, {
      type: "ready",
      sessionId: session.id,
      account: session.account,
      shell: session.shell,
      resumed,
      replayFrom,
    });
  }

  #output(session: Session, chunk: Buffer): void {
    session.outputBytes += chunk.length;
    session.scrollback.push(chunk);
    session.scrollbackBytes += chunk.length;
    while (session.scrollbackBytes > this.#limits.scrollbackBytes && session.scrollback.length > 1)
      session.scrollbackBytes -= session.scrollback.shift()!.length;
    if (session.socket?.readyState === 1) session.socket.send(chunk, { binary: true });
  }

  #resize(session: Session, cols: number, rows: number): void {
    this.#agent
      .call("terminal.resize", { sessionId: session.id, cols, rows }, this.#actor(session.owner))
      .catch(() => undefined);
  }

  #touch(session: Session): void {
    session.lastInputAt = this.#now();
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => this.#end(session, "idle", null), this.#limits.idleMs);
    session.idleTimer.unref();
  }

  #send(session: Session, message: TerminalServerMessage): void {
    if (session.socket?.readyState === 1) session.socket.send(JSON.stringify(message));
  }

  #end(
    session: Session,
    reason: Extract<TerminalServerMessage, { type: "exit" }>["reason"],
    code: number | null,
    by?: TerminalViewer,
  ): void {
    if (session.ended) return;
    session.ended = true;
    if (session.graceTimer) clearTimeout(session.graceTimer);
    if (session.idleTimer) clearTimeout(session.idleTimer);
    this.#send(session, { type: "exit", reason, code });
    session.socket?.close(TERMINAL_CLOSE.ended, reason);
    session.controller.abort();
    this.#agent
      .call("terminal.close", { sessionId: session.id }, this.#actor(by ?? session.owner))
      .catch(() => undefined);
    this.#sessions.delete(session.id);
    const actor = by ?? session.owner;
    this.#audit.record({
      action: "terminal.close",
      outcome: "success",
      actor: { userId: actor.userId, username: actor.username },
      ip: actor.ip,
      target: session.account,
      details: { sessionId: session.id, reason, owner: session.owner.username, code },
    });
  }

  #actor(viewer: TerminalViewer): Actor {
    return {
      kind: "user",
      userId: viewer.userId,
      username: viewer.username,
      role: viewer.role,
      sessionId: viewer.sessionId,
      ip: viewer.ip.slice(0, 64),
    };
  }
}
