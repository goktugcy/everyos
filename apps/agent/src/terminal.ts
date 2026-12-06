import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import type { Writable } from "node:stream";
import type { LinuxIdentities } from "./linux-identities.ts";
import { spawnAccount } from "./account-process.ts";
import { PERSONAL_TERMINAL_SETUP } from "./terminal-personal.ts";
import { OperationError, type Actor } from "@everyos/agent-protocol";
import type { Logger } from "@everyos/logger";
import { TERMINAL_DIRECTORY_UNAVAILABLE, type TerminalStatus } from "@everyos/shared";

/** agent.yaml `terminal:` — the terminal stays disabled until an account is configured. */
export interface TerminalConfig {
  /** Linux account the shell runs as. */
  user: string;
  /** Login shell; defaults to the account's shell from /etc/passwd. */
  shell?: string | undefined;
  /** Root shells must be allowed explicitly. */
  allowRoot: boolean;
  /** Python 3 interpreter that provides the pseudo-terminal (absolute path). */
  python: string;
}

interface Account {
  name: string;
  uid: number;
  gid: number;
  home: string;
  shell: string;
}

const MAX_SESSIONS = 16;
/** Output buffered before the relay is paused (backpressure towards the shell). */
const HIGH_WATER_BYTES = 256 * 1024;

/**
 * Pseudo-terminal relay. Started as root it drops to the account (with its
 * supplementary groups) before anything else; it relays stdin → pty and
 * pty → stdout, and takes bounded JSON input/resize frames on stdin. Exit code: the shell's.
 */
const RELAY = String.raw`
import base64, fcntl, json, os, pty, select, signal, struct, sys, termios
with os.fdopen(0, "rb", buffering=0, closefd=False) as control:
    header = control.readline(32768)
    if not header.endswith(b"\n"):
        sys.exit(126)
    cfg = json.loads(header)
if "personal" in cfg:
${PERSONAL_TERMINAL_SETUP}
if os.getuid() == 0:
    os.initgroups(cfg["user"], cfg["gid"])
    os.setgid(cfg["gid"])
    os.setuid(cfg["uid"])
if os.getuid() != cfg["uid"]:
    sys.exit(126)
env = {
    "HOME": cfg["home"], "USER": cfg["user"], "LOGNAME": cfg["user"], "SHELL": cfg["shell"],
    "TERM": "xterm-256color", "COLORTERM": "truecolor", "LANG": cfg["lang"],
    "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
}
try:
    os.chdir(cfg.get("directory", cfg["home"]))
except OSError as error:
    if "directory" in cfg:
        if "personal" in cfg:
            print(f"Personal terminal workspace chdir failed (errno {error.errno})", file=sys.stderr, flush=True)
        sys.exit(125)
    os.chdir("/")
pid, fd = pty.fork()
if pid == 0:
    os.execve(cfg["shell"], ["-" + os.path.basename(cfg["shell"])], env)
def winsize(rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
winsize(cfg["rows"], cfg["cols"])
def stop(*_):
    try:
        os.kill(pid, signal.SIGHUP)
    except OSError:
        pass
    os._exit(129)
signal.signal(signal.SIGTERM, stop)
def write_all(target, data):
    while data:
        data = data[os.write(target, data):]
watch, pending = [fd, 0], b""
while True:
    try:
        ready = select.select(watch, [], [])[0]
    except InterruptedError:
        continue
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            break
        write_all(1, data)
    if 0 in ready:
        chunk = os.read(0, 65536)
        if not chunk:
            stop()
        pending += chunk
        if len(pending) > 262144:
            stop()
        while b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            try:
                frame = json.loads(line)
                if "data" in frame:
                    write_all(fd, base64.b64decode(frame["data"], validate=True))
                else:
                    winsize(max(2, min(300, int(frame["rows"]))), max(2, min(500, int(frame["cols"]))))
            except (ValueError, KeyError, TypeError, OSError):
                stop()
status = os.waitpid(pid, 0)[1]
code = os.waitstatus_to_exitcode(status)
os._exit(code if code >= 0 else 128 - code)
`;

function readAccounts(): Map<string, Account> {
  const accounts = new Map<string, Account>();
  try {
    for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
      const [name, , uid, gid, , home, shell] = line.split(":");
      if (name && uid && gid && home !== undefined && shell)
        accounts.set(name, { name, uid: Number(uid), gid: Number(gid), home, shell });
    }
  } catch {
    // Not every platform has /etc/passwd entries for real users (macOS).
  }
  return accounts;
}

interface Session {
  id: string;
  ownerId: string;
  child: ChildProcess;
  control: Writable;
}

/**
 * Terminal sessions (docs/terminal.md). The agent decides *who* the shell
 * runs as; the API only decides who may open one. Disabled until
 * `terminal.user` is configured; a root account additionally needs
 * `allowRoot: true`.
 */
export class TerminalManager {
  readonly #config: TerminalConfig | null;
  readonly #logger: Logger;
  readonly #sessions = new Map<string, Session>();
  readonly #lang: string;
  readonly #identities: LinuxIdentities | undefined;
  readonly #personalHomes: string | null;

  constructor(options: {
    config: TerminalConfig | null;
    logger: Logger;
    lang?: string;
    identities?: LinuxIdentities;
    personalHomes?: string | null;
  }) {
    this.#config = options.config;
    this.#identities = options.identities;
    this.#personalHomes = options.personalHomes ?? null;
    this.#logger = options.logger.child({ component: "terminal" });
    this.#lang = options.lang ?? "C.UTF-8";
  }

  status(actor?: Actor): TerminalStatus {
    const resolved = this.#resolve(actor);
    return "reason" in resolved
      ? { enabled: false, reason: resolved.reason }
      : { enabled: true, user: resolved.account.name, shell: resolved.account.shell };
  }

  async *open(
    params: {
      sessionId: string;
      cols: number;
      rows: number;
      directory?: string | undefined;
      personalPath?: string | undefined;
    },
    actor: Actor,
    signal: AbortSignal,
  ): AsyncGenerator<
    | { type: "started"; user: string; shell: string }
    | { type: "output"; data: string }
    | { type: "exit"; code: number | null }
  > {
    if (actor.kind !== "user")
      throw new OperationError("forbidden", "Terminals are opened by users");
    const resolved = this.#resolve(actor);
    if ("reason" in resolved)
      throw new OperationError("unsupported", `${resolved.reason}: terminal is disabled`);
    if (this.#sessions.size >= MAX_SESSIONS)
      throw new OperationError("busy", "Too many terminal sessions");
    if (this.#sessions.has(params.sessionId))
      throw new OperationError("conflict", "Session id in use");
    const { account, python } = resolved;
    let personal: { homes: string; userId: string; path: string } | undefined;
    if (params.personalPath !== undefined) {
      if (
        !this.#identities ||
        !this.#personalHomes ||
        account.uid === 0 ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(actor.userId)
      )
        throw new OperationError("policy_denied", TERMINAL_DIRECTORY_UNAVAILABLE);
      personal = { homes: this.#personalHomes, path: params.personalPath, userId: actor.userId };
    }

    const args = ["-I", "-c", RELAY];
    const child = this.#identities
      ? spawnAccount(account, python, args, "12h", personal !== undefined)
      : spawn(python, args, { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
    child.stdin.on("error", () => undefined);
    const control = child.stdin;
    // Do not expose private paths in process arguments or expand them through systemd.
    control.write(
      JSON.stringify({
        user: account.name,
        uid: account.uid,
        gid: account.gid,
        home: account.home,
        directory: params.directory,
        personal,
        shell: account.shell,
        lang: this.#lang,
        cols: params.cols,
        rows: params.rows,
      }) + "\n",
    );
    const session: Session = { id: params.sessionId, ownerId: actor.userId, child, control };
    this.#sessions.set(session.id, session);
    this.#logger.info("Terminal opened", {
      sessionId: session.id,
      actorUser: actor.username,
      account: account.name,
    });

    const queue: Buffer[] = [];
    let queued = 0;
    let exited: number | null | undefined;
    let wake: (() => void) | null = null;
    const notify = () => {
      wake?.();
      wake = null;
    };
    child.stdout.on("data", (chunk: Buffer) => {
      queue.push(chunk);
      queued += chunk.length;
      if (queued > HIGH_WATER_BYTES) child.stdout.pause();
      notify();
    });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (errors.length < 2_000) errors += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      this.#logger.warn("Terminal relay failed to start", { error });
      exited = null;
      notify();
    });
    child.on("close", (code) => {
      exited = code;
      notify();
    });
    const onAbort = () => this.#kill(child);
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      // Login shells initialize readline after allocating the PTY. Do not invite input
      // before the shell has produced output; startup can otherwise discard keystrokes.
      const startup = setTimeout(() => {
        exited ??= null;
        this.#kill(child);
        notify();
      }, 10_000);
      try {
        if (queue.length === 0 && exited === undefined)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
      } finally {
        clearTimeout(startup);
      }
      if ((params.directory !== undefined || personal) && exited === 125 && queue.length === 0) {
        if (personal && errors.trim())
          this.#logger.warn("Personal terminal workspace could not be opened", {
            sessionId: session.id,
            stderr: errors.trim(),
          });
        throw new OperationError("policy_denied", TERMINAL_DIRECTORY_UNAVAILABLE);
      }
      if (exited !== undefined && queue.length === 0)
        throw new OperationError("failed", "Terminal account could not start");
      yield { type: "started", user: account.name, shell: account.shell };
      while (true) {
        while (queue.length > 0) {
          // At most 48 KiB per event keeps frames well below the protocol limit.
          let chunk = queue.shift()!;
          if (chunk.length > 48 * 1024) {
            queue.unshift(chunk.subarray(48 * 1024));
            chunk = chunk.subarray(0, 48 * 1024);
          }
          queued -= chunk.length;
          if (queued <= HIGH_WATER_BYTES / 2) child.stdout.resume();
          yield { type: "output", data: chunk.toString("base64") };
        }
        if (exited !== undefined) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
          if (queue.length > 0 || exited !== undefined) resolve();
        });
      }
      if (exited !== 0 && errors.trim())
        this.#logger.warn("Terminal relay reported an error", {
          sessionId: session.id,
          stderr: errors.trim(),
        });
      yield { type: "exit", code: exited ?? null };
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.#kill(child);
      this.#sessions.delete(session.id);
      this.#logger.info("Terminal closed", { sessionId: session.id, code: exited ?? null });
    }
  }

  input(sessionId: string, data: string, actor: Actor): void {
    const session = this.#owned(sessionId, actor);
    session.child.stdin?.write(`${JSON.stringify({ data })}\n`);
  }

  resize(sessionId: string, cols: number, rows: number, actor: Actor): void {
    const session = this.#owned(sessionId, actor);
    session.control.write(`${JSON.stringify({ cols, rows })}\n`);
  }

  /** Any terminal-capable user may end a session (administrators ending others' sessions). */
  close(sessionId: string): boolean {
    const session = this.#sessions.get(sessionId);
    if (!session) return false;
    this.#kill(session.child);
    return true;
  }

  closeForUser(userId: string): void {
    for (const session of this.#sessions.values())
      if (session.ownerId === userId) this.#kill(session.child);
  }

  closeAll(): void {
    for (const session of this.#sessions.values()) this.#kill(session.child);
  }

  #owned(sessionId: string, actor: Actor): Session {
    const session = this.#sessions.get(sessionId);
    if (!session) throw new OperationError("not_found", "No such terminal session");
    if (actor.kind !== "user" || actor.userId !== session.ownerId)
      throw new OperationError("forbidden", "This terminal belongs to another user");
    if (this.#identities) this.#identities.resolve(actor);
    return session;
  }

  #kill(child: ChildProcess): void {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 2_000);
    timer.unref();
  }

  #resolve(
    actor?: Actor,
  ):
    | { account: Account; python: string }
    | { reason: "not-configured" | "user-missing" | "root-refused" | "python-missing" } {
    if (this.#identities) {
      if (!actor) return { reason: "not-configured" };
      try {
        return { account: this.#identities.resolve(actor), python: "/usr/bin/python3" };
      } catch {
        return { reason: "not-configured" };
      }
    }
    const config = this.#config;
    if (!config) return { reason: "not-configured" };
    let account = readAccounts().get(config.user);
    // Development on macOS: the agent's own account, which /etc/passwd may not list.
    if (!account && config.user === (process.env.USER ?? "") && process.getuid?.() !== 0) {
      account = {
        name: config.user,
        uid: process.getuid?.() ?? 0,
        gid: process.getgid?.() ?? 0,
        home: process.env.HOME ?? "/",
        shell: process.env.SHELL ?? "/bin/sh",
      };
    }
    if (!account) return { reason: "user-missing" };
    if (account.uid === 0 && !config.allowRoot) return { reason: "root-refused" };
    const shell = config.shell ?? account.shell;
    try {
      if (!statSync(config.python).isFile()) return { reason: "python-missing" };
    } catch {
      return { reason: "python-missing" };
    }
    return { account: { ...account, shell }, python: config.python };
  }
}
