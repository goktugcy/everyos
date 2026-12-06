# Browser terminal (Phase 7.3)

The lazy `everyos.terminal` desktop app connects to a real agent pseudo-terminal through the
same-origin API WebSocket. Each window has its own shell. The browser cannot select an account,
choose a shell, or run a command through an HTTP execution endpoint.

## Copy, paste and touch selection

Right-click or touch and hold inside the terminal to open Copy, Paste, Select all and Select text.
Copy uses the actual xterm selection; Select all selects its scrollback. Existing keyboard copy,
paste and shell interrupt shortcuts remain available. Clipboard reads occur only after choosing
Paste, never when the terminal or menu opens.

When the Clipboard API is unavailable (including ordinary HTTP) or access is denied, Paste opens
a normal text field. Use the browser's native paste controls there and explicitly choose Paste to
send that text to the existing PTY. Select text opens a read-only snapshot of the terminal buffer
with native selection handles and copy controls. Both fields support touch callouts; their
contents are cleared when closed and are not persisted or logged. Paste is disabled while the
terminal is disconnected. These controls do not change terminal authorization or grant host access.

## Configuration and identity

Production terminals use the EveryOS user's own association with an existing local Linux
account. An administrator creates it in the Users app, confirming an EveryOS password and that
Linux account's password. See [Linux account linking](linux-accounts.md) for authentication,
identity storage, host file access and sudo authorization. Production no longer shares one
`terminal.user` identity across all EveryOS users; existing installations must link each user.

Python 3 provides the PTY. PID 1 starts a bounded account unit outside the root agent's read-only
home namespace, with the account's real UID/GID and supplementary groups. Its home, login shell
and fixed environment are used, and the UI shows the real account/shell from the ready frame.
Root and service accounts cannot be linked. The interactive shell has ordinary Linux permissions;
its ability to use sudo and installed tools is determined by the host's policy.

**Open Terminal** on the desktop background, in a Files directory, or on a folder opens a new
shell in that directory. Files resolves the location within the current user's allowed roots.
The PTY changes directory as the linked Linux account. A missing folder, an SFTP-only location,
or a host folder inaccessible to that account displays an error. Launch Terminal from the app
menu to start in the Linux home.

EveryOS personal storage, including Desktop, belongs to the API service account. On Linux the
agent mounts only the current EveryOS user's personal home inside the new terminal, mapping file
ownership for that session through an ID-mapped mount. Files created there retain the service
owner on disk. The mount is not published on the host, and the personal shell runs as the linked
Linux user in a separate user namespace without setuid elevation. Open a regular Terminal from
the app menu for commands requiring sudo. Personal terminals require a kernel and filesystem
supporting ID-mapped mounts, such as ext4, XFS, or Btrfs on the supported Linux versions.

In development, `EVERYOS_DEV_TERMINAL=1 pnpm dev` enables a real PTY as the developer's own
unprivileged account. The e2e stack enables this flag in its disposable state directory. This is
not a terminal simulator and does not grant root access.

Disabled status reasons are `not-configured`, `user-missing`, `root-refused`, and
`python-missing`. The app localizes each reason and directs the administrator to user account linking.

## Authorization and bounds

- `terminal:access` is administrator-only. Registry filtering hides the app from other roles;
  the API and agent enforce authorization independently.
- The API authenticates the WebSocket with the session cookie. Upgrades require a matching
  `Origin` (or a configured public origin) and an unlocked, enabled user with the permission.
  Origin checks prevent cross-site WebSocket hijacking; HTTP deletion also requires CSRF.
- Locking immediately disconnects every terminal socket owned by that browser session. The API
  stops accepting input and resize frames and buffers output for replay. The shell can keep running
  within its existing idle limit. A lock suspends the ordinary disconnect grace period; only the
  same browser session, after unlocking, can reattach a shell that was detached by the lock.
- Every 15 seconds the gateway revalidates session expiry, lock state, account and permissions,
  including for detached shells. Revoked access ends the shell. Reconnection probes the ordinary
  protected status endpoint, so HTTP 401/403 ends retries and 423 pauses them until unlock.
- Limits are four sessions per user and twelve overall, with a 30-minute input idle timeout.
- A dropped connection has a 60-second reconnect grace period. The API retains at most 256 KiB
  of output for replay. A newer attachment replaces the older socket.
- Opening and closing write audit events with actor, system account, session ID, outcome and
  close reason. Keystrokes and shell output are not audited or persisted by EveryOS; output can
  contain secrets. The configured shell may maintain its own history.

## HTTP and WebSocket protocol

All paths below include the `/api` prefix:

| Endpoint                                          | Result                                                                                                                                                                          |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /terminal/status`                            | `{ enabled: true, user, shell }` or `{ enabled: false, reason }`                                                                                                                |
| `GET /terminal/sessions`                          | `{ sessions: TerminalSessionView[] }`; own sessions, or all with `users:manage`                                                                                                 |
| `DELETE /terminal/sessions/:id`                   | End an owned session (or any with `users:manage`); `204`                                                                                                                        |
| `GET /terminal/ws?cols=80&rows=24&session=<uuid>` | WebSocket upgrade; omit `session` for a new shell. Optional `offset` is the next output byte to replay. For a new shell, `root` and `path` specify the initial Files directory. |

Client keystrokes/paste are UTF-8 **binary** frames, each at most 64 KiB. Client controls are
JSON **text** frames: `{ "type": "resize", "cols": 80, "rows": 24 }`. Columns range from 2 to
500, rows from 2 to 300. Output arrives as binary frames and is passed to xterm as bytes, so
UTF-8 decoding works across frame boundaries. Server text frames are:

```json
{ "type": "ready", "sessionId": "<uuid>", "account": "server-operator", "shell": "/bin/bash", "resumed": false, "replayFrom": 0 }
{ "type": "exit", "reason": "exited", "code": 0 }
```

Exit reasons: `exited`, `idle`, `closed`, `revoked`, `error`; `code` can be `null`.
Final close codes: `4000` ended, `4403` disabled/agent unavailable, `4404` session missing,
`4409` opened elsewhere, `4410` directory unavailable, `4429` session limit. The app localizes them and offers an explicit
new-session action. It never automatically creates a replacement after a final close or exit.
Close code `4423` means the browser session is locked and the connection can resume after unlock.

## Client lifecycle

Unexpected drops retry with exponential delays from 500 ms up to 5 seconds, stopping before
55 seconds. During a lock the client pauses retries and retains the terminal session ID, then
reattaches automatically after the password is accepted. The client asks for output from the last
byte it received. When the API still has that offset, the client appends the missing bytes to the
existing terminal screen. When a reload discards the local screen or a long gap exceeds the
server buffer, the client rebuilds from the remaining bounded replay.

The session ID is stored in `sessionStorage`, scoped by user and window, so a page reload can
reattach within the grace period. IDs are not stored in synchronized desktop preferences. If
browser storage is unavailable, reconnect works in memory, but reload cannot resume that shell.

Closing a window sends a CSRF-authenticated DELETE with `keepalive: true` and closes its socket.
The socket also uses close code `4000` to signal explicit closure if the `ready` frame has not
delivered an ID yet. The API refuses to create a shell on an already closed socket and checks
quotas again after the asynchronous agent status request, preventing concurrent openings from
exceeding limits.
Page navigation/reload only detaches, preserving the reconnect grace. Sign-out ends the tab's
shells before revoking the browser session. If the network prevents deletion, server grace/idle
and permission checks still bound the shell's lifetime.

The sessions dialog filters to the current user's sessions and allows ending detached shells
through the desktop confirmation dialog. Attached shells are closed through their own windows.

ResizeObserver and the fit addon track window size; resize controls are debounced by 100 ms and
clamped to protocol limits. Font, font scaling and colors come from existing CSS tokens and
update with every theme. Native clipboard shortcuts work; reserved desktop shortcuts (including
Ctrl/Cmd+K and Ctrl+Alt window commands) remain available while terminal input is focused.
Other input goes to the shell. Observers, subscriptions, resize/reconnect
timers, xterm and the socket are disposed when the app unmounts.

## Verification

Pure helper and connection tests exercise final close decisions, backoff, sizing/debounce,
protocol frames and binary paste bounds. `tests/e2e/tools-terminal.spec.ts` exercises the real
PTY through the built API and agent, including output, reload/reattach, closing and viewer denial.
The installed Linux qualification also opens the personal storage root, Desktop and a nested
Desktop folder. It checks reads and writes as the linked account, on-disk ownership and isolation
from other processes running under the same Linux account.
Run `pnpm check`, `pnpm build`, then `pnpm test:e2e`.
