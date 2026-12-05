import type { TerminalClientMessage, TerminalStatus } from "@everyos/shared";
import { api, ApiRequestError } from "../../../lib/api.ts";
import type { FileLocation } from "../files/lib.ts";
import {
  closeReason,
  inputFrames,
  readSession,
  reconnectDelay,
  saveSession,
  serverMessage,
  terminalUrl,
  type EndReason,
} from "./helpers.ts";

export type ConnectionState =
  | { phase: "connecting" | "reconnecting" }
  | { phase: "connected"; account: string; shell: string; resumed: boolean }
  | { phase: "ended"; reason: EndReason; code: number | null };

interface Options {
  key: string;
  location?: FileLocation | undefined;
  size: () => { cols: number; rows: number };
  state: (state: ConnectionState) => void;
  output: (bytes: Uint8Array) => void;
  reset: () => void;
}

/** One socket per window; a retry never silently starts another shell. */
export class TerminalConnection {
  readonly #options: Options;
  #id: string | null;
  #offset: number | null = null;
  #socket: WebSocket | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #probe: AbortController | null = null;
  #disposed = false;
  #endOnDispose = false;
  #ended = false;
  #locked = false;
  #ready = false;
  #attempt = 0;
  #droppedAt: number | null = null;
  #termination: Promise<void> | null = null;

  constructor(options: Options) {
    this.#options = options;
    this.#id = readSession(options.key);
  }

  start(): void {
    this.#connect();
  }

  setLocked(locked: boolean): void {
    if (this.#disposed || this.#ended || this.#locked === locked) return;
    this.#locked = locked;
    if (locked) {
      this.#ready = false;
      clearTimeout(this.#timer);
      clearTimeout(this.#deadline);
      this.#probe?.abort();
      this.#attempt = 0;
      this.#droppedAt = null;
      this.#options.state({ phase: "reconnecting" });
      return;
    }
    // The server closes the previous socket on lock. It can still deliver
    // a queued ready frame, which tells us which shell to reattach.
    if (!this.#socket) this.#connect();
    else if (!this.#ready) {
      const socket = this.#socket;
      this.#timer = setTimeout(() => socket.close(), 8_000);
    }
  }

  input(data: string): void {
    if (
      this.#locked ||
      !this.#ready ||
      this.#disposed ||
      this.#socket?.readyState !== WebSocket.OPEN
    )
      return;
    for (const frame of inputFrames(data)) this.#socket.send(frame);
  }

  resize(size: TerminalClientMessage): void {
    if (
      !this.#locked &&
      this.#ready &&
      !this.#disposed &&
      this.#socket?.readyState === WebSocket.OPEN
    )
      this.#socket.send(JSON.stringify(size));
  }

  dispose(end: boolean): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#endOnDispose = end;
    clearTimeout(this.#timer);
    clearTimeout(this.#deadline);
    this.#probe?.abort();
    if (end && this.#id) this.#terminate(this.#id);
    const socket = this.#socket;
    if (end && socket?.readyState === WebSocket.CONNECTING) {
      // Aborting an upgrade loses the close code before the server knows which shell to end.
      this.#deadline = setTimeout(() => socket.close(4000), 8_000);
      socket.onopen = () => {
        clearTimeout(this.#deadline);
        socket.onopen = null;
        socket.close(4000);
      };
    } else socket?.close(end ? 4000 : 1000);
  }

  end(): Promise<void> {
    this.dispose(true);
    return this.#termination ?? Promise.resolve();
  }

  #terminate(id: string): void {
    saveSession(this.#options.key, null);
    this.#termination = api<void>(`/terminal/sessions/${id}`, {
      method: "DELETE",
      keepalive: true,
    }).catch(() => undefined);
  }

  #finish(reason: EndReason, code: number | null = null): void {
    this.#ended = true;
    this.#ready = false;
    clearTimeout(this.#timer);
    clearTimeout(this.#deadline);
    this.#probe?.abort();
    saveSession(this.#options.key, null);
    this.#id = null;
    this.#options.state({ phase: "ended", reason, code });
    this.#socket?.close();
  }

  #connect(): void {
    if (this.#disposed || this.#ended || this.#locked) return;
    this.#options.state({
      phase: this.#id !== null || this.#droppedAt !== null ? "reconnecting" : "connecting",
    });
    const { cols, rows } = this.#options.size();
    const socket = new WebSocket(
      terminalUrl(location.origin, cols, rows, this.#id, this.#offset, this.#options.location),
    );
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    this.#timer = setTimeout(() => socket.close(), 8_000);
    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (socket !== this.#socket) return;
      if (typeof event.data === "string") {
        const message = serverMessage(event.data);
        if (!message) {
          if (!this.#disposed) this.#finish("error");
          return;
        }
        if (this.#disposed) {
          // A queued ready frame can arrive while a window's socket is closing.
          if (message.type === "ready" && this.#endOnDispose) this.#terminate(message.sessionId);
          return;
        }
        if (message.type === "exit") {
          this.#finish(message.reason, message.code);
          return;
        }
        if (this.#id !== message.sessionId) this.#offset = null;
        this.#id = message.sessionId;
        saveSession(this.#options.key, this.#id);
        clearTimeout(this.#timer);
        clearTimeout(this.#deadline);
        this.#attempt = 0;
        this.#droppedAt = null;
        if (this.#locked) return;
        this.#ready = true;
        // Keep the xterm screen when the server can replay exactly where it left off.
        if (this.#offset === null || this.#offset !== message.replayFrom) this.#options.reset();
        this.#offset = message.replayFrom ?? null;
        this.#options.state({ phase: "connected", ...message });
      } else if (
        !this.#disposed &&
        this.#ready &&
        !this.#locked &&
        event.data instanceof ArrayBuffer
      ) {
        if (this.#offset !== null) this.#offset += event.data.byteLength;
        this.#options.output(new Uint8Array(event.data));
      }
    };
    socket.onclose = (event) => {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      if (socket !== this.#socket) return;
      if (this.#disposed) {
        clearTimeout(this.#deadline);
        return;
      }
      if (this.#ended) return;
      clearTimeout(this.#timer);
      this.#socket = null;
      this.#ready = false;
      const reason = closeReason(event.code);
      if (reason) this.#finish(reason);
      else this.#retry();
    };
  }

  #retry(): void {
    if (this.#disposed || this.#ended || this.#locked) return;
    if (this.#droppedAt === null) {
      this.#droppedAt = Date.now();
      this.#deadline = setTimeout(() => this.#finish("reconnect-timeout"), 55_000);
    }
    const delay = reconnectDelay(this.#attempt++);
    if (Date.now() - this.#droppedAt + delay >= 55_000) {
      this.#finish("reconnect-timeout");
      return;
    }
    this.#options.state({ phase: "reconnecting" });
    this.#timer = setTimeout(() => void this.#reconnect(), delay);
  }

  async #reconnect(): Promise<void> {
    if (this.#disposed || this.#ended || this.#locked) return;
    const probe = new AbortController();
    this.#probe = probe;
    try {
      // Upgrade failures have no readable HTTP status in browsers. Probe through
      // the normal client so a lock pauses retries and revoked access ends them.
      const status = await api<TerminalStatus>("/terminal/status", { signal: probe.signal });
      if (probe.signal.aborted) return;
      if (!status.enabled) this.#finish("disabled");
      else this.#connect();
    } catch (error) {
      if (probe.signal.aborted) return;
      if (error instanceof ApiRequestError && [401, 403].includes(error.status))
        this.#finish("revoked");
      else this.#retry();
    } finally {
      if (this.#probe === probe) this.#probe = null;
    }
  }
}
