# Architecture decision log

Short records of decisions that are not obvious from the code. Newest last.

## D1 — Node.js 26 as the runtime (2026-10)

**Decision:** Target Node.js 26. It becomes LTS on 2026-10-28 and is supported until 2029-04-30.
The `.deb` package will ship its own Node runtime under `/usr/lib/everyos/node`.
**Why:** Distribution Node packages are too old and vary across Ubuntu/Debian releases. Node 26
gives us `node:sqlite` as a release candidate, built-in TypeScript type stripping, and long
support. Node 24 leaves active LTS on 2026-10-20.
**Consequence:** contributors need Node 26 (`.node-version`).

## D2 — `node:sqlite` instead of better-sqlite3

**Decision:** Use the built-in `node:sqlite` (stability 1.2, release candidate since v25.7), wrapped
by `@everyos/database`.
**Why:** It removes the only native addon. Otherwise we would need per-architecture, per-ABI
prebuilt binaries in CI and in the package. It also provides online backups (`backup()`), which
the pre-migration backup uses.
**Escape hatch:** all SQL goes through the `Database` class, so switching to better-sqlite3 is
contained in one package.

## D3 — No transpiler in development; esbuild bundles for production

**Decision:** Development runs `.ts` directly with Node type stripping (`erasableSyntaxOnly`).
Production bundles `apps/api` and `apps/agent` into single ESM files with esbuild.
**Why:** It needs fewer dev dependencies (no tsx/ts-node), and the deployable artifacts are two
files plus static assets with no `node_modules` on the server. That makes ARM64/AMD64 packaging
trivial.

## D4 — TypeScript 6.0, not 7

**Decision:** Pin TypeScript 6.0.x.
**Why:** typescript-eslint (type-aware linting) supports `typescript <6.1`. TypeScript 7 (the Go
port) does not yet expose the compiler API that linters need. Revisit when typescript-eslint
supports it.

## D5 — scrypt for password hashing

**Decision:** Use scrypt from `node:crypto` with N=2¹⁶, r=8, p=2 in a self-describing hash format
that supports rehashing.
**Why:** It is OWASP-recommended, needs no native dependency, and runs in libuv's thread pool, so
it does not block the event loop. Argon2id would need a native addon; `crypto.argon2` in Node is
still experimental. The hash format allows migrating to Argon2id later.
**Measured cost:** each verification temporarily allocates about 64 MiB, which is released
afterwards (API RSS 72 → 139 → 75 MiB measured on an M2 dev machine).

## D6 — Agent protocol: NDJSON over a Unix socket with a mutual HMAC handshake

**Decision:** Use newline-delimited JSON frames (1 MiB maximum), a typed operation registry
validated with zod on both ends, and a challenge–response with a shared key.
**Why:** Node cannot read `SO_PEERCRED`. Socket permissions and possession of the group-readable
key together give group-level peer identity without a native addon. JSON keeps the protocol
debuggable. A generic "exec" operation is deliberately excluded.

## D7 — The API owns host-independent work; the agent owns privileged and host introspection work

**Decision:** The API never reads privileged host interfaces or the Docker socket. The agent
collects host information (Phase 1) and will perform privileged operations (Phase 3+).
Unprivileged high-frequency metrics may later be read by the API directly if measurements show
the extra hop matters.
**Why:** It keeps one clear privilege boundary.

## D8 — Zod-free browser contracts

**Decision:** The root entry of `@everyos/shared` contains only types and constants. Zod schemas
live in `@everyos/shared/schemas`.
**Why:** The schemas are top-level side-effectful calls that bundlers cannot tree-shake. Importing
them pulled about 90 KB (minified) of zod into the web client. The initial web chunk is now
329 KB raw / 105 KB gzip.

## D9 — First-run setup token

**Decision:** Creating the first account requires a token from
`/var/lib/everyos/setup-token` (0600).
**Why:** It prevents anyone on the network from claiming a fresh instance before its owner (the
same pattern as Jenkins and Grafana's admin bootstrap). In development the token is also printed
to the console.

## D10 — Turkish default UI language

**Decision:** The UI defaults to Turkish regardless of the browser language. The last choice on a
device (local storage) applies before sign-in, and the user's saved preference applies after.
**Why:** This is a product requirement. Browser negotiation would silently show English to most
users.

## D11 — Desktop ownership and client persistence (2026-10)

Desktop preferences and wallpapers use `preferences:manage`, available to every role for its own
account. The API takes ownership only from the authenticated session. This does not grant viewers
host mutations or instance configuration rights. Security preference edits and wallpaper deletion
are audited. Session locking is enforced by the API, with explicit read exceptions needed to
render the lock screen after a reload.

Desktop resources pause while locked and refresh after the server confirms unlock. The shared
API client can resume a blocked GET within the same browser session. Terminal sockets detach
immediately, keeping the shell and bounded replay buffer within the existing idle limit.
Suspended shells can reattach only from the unlocked session that owned the socket.

Preference writes are serialized per document and debounced. Logout waits for in-flight writes;
failed writes are retried only within the same signed-in session. UI resets save defaults through
that queue rather than racing a DELETE against an earlier PUT. A failed load shows an error and
retry control, preserving saved user data.

The reusable theme and window state engines live in packages. Desktop-specific React UI remains
under `apps/web/src/desktop`; glass primitives stay in `apps/web/src/components/ui` until a second
consumer justifies extracting `packages/ui`. The earlier package-extraction milestone is deferred,
not represented by an empty workspace package. Dock badges and capability-gated future app
manifests remain future extensions; no placeholder apps are registered.

## D12 — Raw counters in the agent, rates and history in the API (2026-10)

The agent returns raw cumulative counters (`/proc/stat`, `/proc/net/dev`, `/proc/diskstats`) and
instantaneous values. The API derives rates from consecutive samples. This keeps agent operations
stateless and cacheable, lets one sample serve every subscriber, and keeps all retention logic in
the unprivileged process. Fast (2 s) sampling runs only while someone watches; a 60 s background
sampler feeds 24 h of minute averages in memory. Persistent history (SQLite) is deferred until a
widget or alert needs it, to avoid write amplification on SD cards.

## D13 — systemctl/journalctl JSON output instead of D-Bus bindings (2026-10)

Native D-Bus bindings would require a compiled addon or a large dependency. `systemctl
--output=json`, `systemctl show --timestamp=unix` and `journalctl --output=json` are stable,
machine-readable interfaces on every supported distribution (systemd ≥ 248 for JSON unit lists).
They run through the agent's restricted `execFile` helper, never a shell. Revisit if per-call
process start-up cost shows up in Raspberry Pi measurements.

## D14 — Development simulator for systemd and journald (2026-10)

macOS development machines and CI need deterministic service and log data. A simulator implements
the same interfaces in memory and is selected only in development (automatically when the tool is
missing, or with `EVERYOS_AGENT_SIMULATE=1`). Every simulated response carries
`source: "simulated"`, which the UI labels, and the agent refuses the variable in production.
Metrics, storage and processes are never simulated; on macOS they are real readings with
Linux-only fields reported as unavailable.

## D15 — One multiplexed SSE stream per tab (2026-10)

Server-sent events instead of WebSockets: one-way server → browser is all live metrics and logs
need, they work through every reverse proxy and `tailscale serve`, reconnect automatically, and
reuse cookie authentication and the CSRF model unchanged. Topics are multiplexed on one
`/api/events` connection to stay within browsers' per-origin connection limits; log tails are a
separate stream because they carry per-viewer filters.

## D16 — Docker discovery does not establish ownership (2026-10)

Use the Engine API through the agent for discovery, detail, lifecycle, stats and logs. Container
labels are untrusted metadata, so explicit Compose imports in SQLite are the only source of
imported ownership. Managed ownership is reserved for the Phase 5 installer. External containers
have a limited lifecycle action set; project actions require import and revalidate the recorded
local Compose files. Existing host configuration remains the owner's responsibility. No automatic
cleanup or prune is introduced.

Compose uses its CLI to preserve existing host files, environment files and multi-file projects.
The agent uses fixed argument arrays, minimal environment and the same explicit Unix socket as
discovery. Only start is allowed for a project containing a protected container: up/update may
recreate services and therefore cannot bypass protection.

## D17 — Bounded catalog data and stdin-based managed Compose (2026-10)

Catalog readers consume bounded HTTP and in-memory ZIP data instead of cloning/executing upstream
repositories. Every redirect resolves and pins a validated public address unless the administrator
explicitly grants private-source access. Snapshots replace data atomically and never own installed
applications. Unsupported templates/features are visible outcomes rather than guessed conversions.

Managed applications use a UUID project namespace, a private agent-owned ownership marker, and
configuration encrypted in SQLite with a per-instance SecretBox context. Compose receives the
configuration through stdin so decrypted secrets never require a persistent or temporary file.
The mutation is a typed unary operation; a separate authenticated read-only SSE stream reports the
API job state. Initial failure rolls back only that namespace while preserving all data and images.
Updates do not yet provide application-data rollback.

Do not heuristically replace fixed upstream password literals with independent random values:
multiple services and connection strings may rely on the same literal. Preserve the source's
relationships and require acknowledgement of a fixed-credential warning. Declared generators are
supported explicitly; secret-valued interpolation defaults require user input. Port edits retain
the source's host-IP binding instead of broadening loopback-only exposure.

## D18 — Durable managed deployments and bounded compatibility (2026-10)

Resolve images for the host architecture and seal the pinned deployment separately at the agent,
using a key derived from its persistent IPC key. Updates pull before changing services and restore
the previous artifact after an unhealthy `up`. This restores images/configuration, not application
database changes. Initial failure/removal never deletes app data, volumes or images.

Persist root-owned install intent and terminal job identity. Reconciliation matches the exact API
job after interruption and does not infer success from running containers. All managed lifecycle
paths share project locks, including generic Docker controls and the source of a data copy.

Normalize embedded Coolify configuration into bounded, fixed-name read-only files on verified
root-private tmpfs; durable content remains sealed. Keep proxy/DNS/TLS configuration owner-managed.
Swarm, Windows, builds/hooks and external files are explicit unsupported outcomes of the standalone
Linux Compose contract. Use RE2 for untrusted catalog field constraints. Copy only stopped owned
app-data files/directories, with entry/byte bounds and no links or special files.

Verified with a root agent, UID 1000 API and real Docker in a dedicated ARM64 Linux VM. See
[app-store.md](app-store.md) and [phase5-acceptance.json](phase5-acceptance.json).

## D19 — Built-in widgets on shared server topics (2026-10)

Widgets are built-in manifests and renderers. Catalog entries can only be matched to built-in
adapters by deployed image repository, so app data reaches the desktop without executing remote
code. A sandboxed third-party widget model is deferred, and would need its own permission bridge.

Data is collected on the server behind reference-counted topics, multiplexed on the existing SSE
stream (D15) as `event: data`. This was chosen over per-widget polling: N widgets in M tabs cost
one collector, permissions are enforced per subscriber with per-subscriber views, and an app being
offline is a state, not an exception. Collectors exist only while someone is subscribed.

App integrations are explicit administrator consent, with sealed write-only credentials, a
managers-only default audience, and an SSRF-checked client that allows LAN/loopback but never
link-local/metadata addresses and never follows redirects. Feeds minimize data in the API rather
than in the browser.

Layouts are a per-user preference document. Desktop widgets use a coarse 80 px grid that refuses
overlaps. When the work area shrinks, an effective layout moves widgets to free cells, and the
saved layout adopts it on the next change. Widgets on missing virtual desktops move to the first
one, like windows.

## D20 — Notifications as conditions and events in SQLite (2026-10)

Problems that last (a failed service, a full disk) are conditions that are raised and resolved,
while results (an install, a backup) are deduplicated events. Both live in SQLite with per-user
read and dismiss state, and visibility follows each kind's permission. Delivery reuses the
per-tab SSE stream (D15). External channels plug in through a provider interface. A message
queue or a separate notification service was not justified for one host.

## D21 — Files in the API's identity, update and scheduler jobs in the background (2026-10)

The file manager runs in the unprivileged API, so the operating system stays the final boundary
and the root agent never touches user files. Package jobs and scheduled tasks run as background
jobs independent of HTTP requests, one update job at a time. Scheduled tasks are a closed set of
predefined actions, and every run re-checks the owner's current permissions instead of storing
a capability at creation time.

## D22 — Backups as checksummed directories, restores staged for the next start (2026-10)

A backup is a private directory of files described by a manifest written last, not one big
archive: app data written by the agent does not have to be copied twice, verification can name
the broken file, and a download is a plain tar generated on the fly (its size is known up front).
Database snapshots use SQLite's online backup API and leave out sessions. A full database
restore is staged and applied before the database is opened at the next start, because replacing
an open database under a running server would leave every in-memory service stale. Desktop
settings and app data are restored live. Database restores across installations with a different
server secret are refused, because encrypted secrets (including 2FA) could not be read.

App data is captured only while the app is stopped: copying a running database file by file is
not a consistent backup. The agent's stream protocol has no flow control, so archives are pulled
in 512 KiB chunks by the API and pushed back in chunks for a restore; the agent never reads or
writes files at paths chosen by the API. Archives are produced and validated by EveryOS's own
tar code (regular files, directories and symlinks only) instead of the system `tar`, so
validation and extraction rules are explicit and identical on every host.

## D23 — Tailscale is read and explained, never configured (2026-10)

EveryOS reads tailscaled's LocalAPI and compares Serve/Funnel handlers with its own configuration
(published URL, `publicOrigins`, trusted proxy) instead of offering buttons that change Tailscale.
Changing network exposure from the web UI would be an administrative action with a large blast
radius, and the CLI remains the single place where it happens. Public exposure through Funnel
raises a security notification.

## D24 — Private trash on source roots and account homes in every backup (2026-10)

Normal file deletion moves into private per-account storage on the source root, keeping data
recoverable without copying or deleting it across filesystems. Original paths are metadata; they
are validated again at restore time, and existing names are never silently overwritten. Internal
trash storage is unreachable through ordinary file routes. Permanent deletion is a distinct
authorized, confirmed and audited action. This is EveryOS's trash, independent of a host desktop.

Existing EveryOS home directories, including their private trash, join all backup triggers. Homes
are API-owned data, so the unprivileged API captures/restores them without adding an agent
operation. Archive contents are declared by account id in the manifest; restore matches only
existing ids and is separately selected. Safety backup, draining active file operations, private
validated staging and rollback protect a replacement. Host mounts and unsupported current data
are refused for replacement. Older version-1 manifests without homes remain readable.

## D25 — Linux power telemetry and private folder image assets (2026-10)

Power is read only by the agent, from Linux power_supply sysfs. Missing sensors stay unknown;
reported charger limits never become consumption estimates. Other platforms expose unavailable
instead of adding a second collector. The menu bar reflects the managed host, not the viewing
browser's battery.

Folder icon choices belong to the user's appearance document, including per-location overrides.
Owned raster uploads share the existing wallpaper table and snapshot storage, distinguished by
safe `folder-icon-` filenames. Purpose checks isolate both endpoint families. This keeps backup,
restore and account deletion complete without a new image store or database migration. Uploaded
references are validated against ownership, and used assets cannot be deleted.

See [power and folder icons](power-and-folder-icons.md) for formats, limits and behaviour.

## D26 — EveryOS naming with backwards-compatible stored data (2026-10)

EveryOS is the product name. Workspace packages use `@everyos/*`, environment variables use
`EVERYOS_*`, built-in app ids use `everyos.*`, and fresh Linux installations default to
`/etc/everyos`, `/var/lib/everyos`, `/usr/lib/everyos` and `/run/everyos`. Fresh databases are
`everyos.db`; downloads and new backup/theme manifests also use the new name.

The rename must not reinitialize an existing installation. API and agent configuration accept
`OTUKEN_*` aliases, with `EVERYOS_*` taking precedence. The default config paths fall back to
existing `/etc/otuken` files, the API reuses an existing legacy database, and no host directory,
account, service or container is renamed automatically. Existing app ids and the dusk wallpaper
id normalize on preference reads. Browser language/theme caches and session cookies can still be
read under their old names. Legacy theme and backup archives remain importable and restorable.

Version-1 cryptographic salts, derivation purposes, recovery-code hashes and agent handshake
domains retain their original bytes. Managed Compose project ids (`otk-*`), Compose placeholders
and inline-file extension names, private trash directories and home folder metadata keep their
persisted identifiers; changing these without a migration could lose access to owned data or
weaken protection. Both the old and new systemd service names are protected. The owner renamed
the public GitHub repository to `goktugcy/everyos`. Repository metadata, installation defaults and
security-report links use that name; release publication explicitly targets `GITHUB_REPOSITORY`.
The updater and bootstrap installer map only the old owner's GitHub Releases root to the new
root, preserving the configured public key and all custom sources. Configuration reads expose
the effective new source without silently rewriting root-owned files.

## D27 — Signed releases and independent database-aware recovery (2026-10)

EveryOS releases are separate from ordinary host APT updates. A root-owned Ed25519 trust anchor
verifies bounded metadata and exact architecture-specific Debian packages. The browser and CLI
use authenticated API operations; they cannot choose a privileged URL, key, script or command.
The first installer caches its verified package so the first self-update has a recovery artifact.

A dedicated root systemd worker survives API/agent restarts. A fresh verified archive preserves
all account homes; an additional offline SQLite snapshot captures the exact downtime boundary.
Durable transaction markers and package/schema/health checks recover the previous binary and
database together after installation failure, failed migration or interruption. Release migrations
are database-only until an external-data recovery contract exists. Root journal and fsynced audit
records survive database restoration. Purge keeps data, keys, backups and cached recovery packages;
deleting retained data is a separate owner action. See [packaging.md](packaging.md).

## D28 — Self-contained release bootstrap (2026-10)

The one-command installer is a generated GitHub release asset. The release signer embeds the
reviewed Python verifier and its derived Ed25519 public key into a Bash template, then signs the
exact resulting bytes with the existing publisher key. It does not fetch unsigned executable
code at runtime. HTTPS to the official release establishes trust for the pipe-to-Bash path;
independent key verification, script inspection and detached-signature verification remain a
manual alternative. A custom installation domain has not been configured.

Platform checks and an existing-database refusal precede prerequisite installation. Temporary
code and key files live under a root-private `/var/lib` directory because the verifier rejects
keys under writable ancestors such as `/tmp`; an exit trap removes only that generated directory.
The underlying Python installer persists the verified recovery package and root-owned trust
configuration. Existing installations continue through the authenticated update workflow.

## D29 — Personal OS identity and a bundled default wallpaper (2026-10)

The owner positions EveryOS as a personal OS experience on an existing Linux installation.
The README, product tagline and About descriptions lead with files, apps and a personal browser
workspace. The owner-provided logos, desktop screenshot and mountain artwork are stored locally;
the README selects a readable wordmark for each color scheme.

The mountain image gets a new built-in preset instead of replacing the existing Dusk preset.
The default Liquid Dark theme resolves to that preset; explicit user wallpaper choices continue
to take precedence. Built-in assets are public, while uploaded images keep their authenticated
ownership boundary. Photographic presets use worst-case black/white contrast bounds, are static,
and fall back to CSS if the packaged image cannot load. See [branding.md](branding.md).

## D30 — Automatic network access for fresh installations (2026-10)

At the owner's request, the verified installer from 0.1.2 enables an IPv4 wildcard binding only when
no API conffile exists before package installation.
Choosing one detected interface address would remove loopback connectivity required by the
verified installer, CLI and independent update worker, and would fail after address changes.
The wildcard binding accepts the host's current LAN and Tailscale addresses while keeping those
local control paths. The packaged conffile remains loopback-only: changing its default would also replace an
unchanged older conffile on upgrade, even with `--force-confold`. The initial installer writes
the wildcard binding atomically with the original owner/group/mode and restarts only EveryOS's API.
Generic API/development defaults remain loopback-only; upgrades preserve existing conffiles
and require an owner action to change their network exposure.

The installer enumerates actual active IPv4 interfaces with the packaged `iproute2` dependency
and advertises only addresses whose health endpoint responds. It does not infer a public WAN
address or modify firewalls, router mappings or Tailscale. Existing HTTP transport warnings,
authentication, permissions, CSRF checks and the unprivileged API remain in effect.

Browser UUID generation uses `crypto.randomUUID` when available, with a UUIDv4 fallback backed
by `crypto.getRandomValues`. The latter is available over ordinary HTTP; opening a host-IP URL
must not break initial widget preferences, file uploads or Pulse uploads.

## D31 — Per-user Linux identities and verified system authorization

Production binds each EveryOS UUID to an existing local Linux account after EveryOS
re-authentication and PAM proof. Root-owned records pin name and UID. Credentials are never
persisted or included in process arguments. EveryOS roles remain an independent restriction.

The root agent retains `ProtectHome=read-only`. PID 1 starts bounded account units outside that
mount namespace, so a normal login can write its home without weakening the agent's protection.
File/system workers receive fixed typed operations and no privilege keys. Host files always use
the account's unprivileged UID and supplementary groups, including while sudo is verified.

Root-only typed operations require sudo to execute a fixed root-owned authorization witness.
Password verification originally granted the authenticated EveryOS session five minutes of access;
D35 adds explicit durable durations. The password is discarded immediately. Actual sudoers
authorization is checked instead of inferring
rights from group names. Restricted sudoers rules for unrelated commands do not authorize EveryOS;
those commands remain available normally in the terminal. Existing unit/container protection
still applies. Existing personal storage stays API-owned, preserving desktop data and backup
access; Linux homes are additional host locations. Private host widget sources use the
subscriber's account. See [Linux account linking](linux-accounts.md) for details.

## D32 — Explicit all-entity Home Assistant scopes and a native panel

All-entity access is an explicit connection setting, separate from per-widget selection.
Missing scope fields retain existing selected allowlists, so upgrading never silently exposes
presence or other previously hidden entities. New UI connections visibly choose All by default;
changing an existing connection requires an administrator action. The audience remains managers
unless explicitly shared. PATCH schemas omit creation defaults to preserve untouched settings.

The native panel and widgets share the sanitized states topic. Fixed service contracts cover
common device domains without exposing an arbitrary Home Assistant service endpoint. Fresh
state/capability checks, numeric bounds and option membership are enforced on the server.
Unlocking requires an explicit confirmation. Read-only entities remain useful in the same panel.
Direct refresh reads recheck audience and settings after collection to avoid returning a result
from a revoked scope. EveryOS never fabricates a state after accepting a command.

### D33 — Device registry recognition with optional logos

Home Assistant device metadata comes from three fixed WebSocket registry reads rather than
inferring brands/models from entity names or integration platforms. Sanitize and cache it on
the API, then join it only to scoped states. The default panel groups physical devices and puts
secondary controls in details; an entity view keeps virtual items accessible. Registry failures
leave state/control functionality intact and are visible in the UI. Brand logos use a fixed,
bounded same-origin PNG proxy to Home Assistant Brands, with local device symbols as fallbacks;
the CSP and credential isolation stay unchanged.

### D34 — Signed EveryOS release notifications

Poll the existing agent release manager rather than introducing a second version feed. The API
monitor performs system-actor status/check reads in production, with hourly remote checks and
15-minute error backoff. A durable notification condition keyed by candidate version preserves
per-user read/dismiss state across checks and restarts. Manual About requests observe that same
condition. Allowing system actors for the two non-installing operations enables unattended
notification discovery; installation remains an explicit user action under existing controls.

### D35 — Explicit durable Linux privilege durations

The owner needs one-time Linux privilege verification with selectable finite or indefinite
lifetimes. Explicit duration requests create an account-wide grant; legacy requests without a
duration retain five-minute session grants. Logout and desktop lock revoke only session grants.
Manual privilege lock revokes both scopes. Increasing or changing duration requires PAM and
actual sudo witness authentication again; no password is persisted or replayed.

Store grants in a root-owned private atomic sidecar, pinning the EveryOS UUID and Linux name/UID.
Keep the existing binding-file shape compatible with older agents. Bind the sidecar to the
binding file's content and filesystem stamp so an older agent's unlink/relink cannot reactivate
an indefinite grant. Unrelated users' binding changes preserve their grants. Link changes,
account replacement and EveryOS disable/delete revoke the affected user's grant.

Every privileged call rechecks PAM account policy and root's fixed sudoers command-list query.
Policy denial removes the grant and fails closed. Current EveryOS roles and protected-resource
checks remain independent. One month is exactly 30 days; finite expiry uses wall-clock timestamps
across restarts. No option elevates file-manager workers above the mapped Linux identity.

### D36 — Automatic application defaults and durable available-port allocation

Provide PUID/PGID from the linked Linux account and TZ from the agent, not from browser input
or process-environment interpolation. A fixed read-only `apps.defaults` operation is permissioned
and validated. Hide these canonical inputs in the installer and move optional parameters/ports
under Advanced settings. Genuine required external configuration remains explicit; app-native
setup happens after launch. Existing deployments are not silently reconfigured.

Let Docker allocate omitted published ports atomically. Then verify the exact owned project's
bindings, recreate that deployment with fixed ports, and seal the resulting Compose. Merely saving
the allocation is insufficient: Docker reassigns an ephemeral HostConfig binding on restart.
The final pinning deployment is part of installation success and failure cleanup. Retry/update
reuse saved allocations. Keep explicit host-IP and protocol restrictions. An explicit manual port
remains an explicit port, including normal failure when another host service owns it.

Share measured icon-caption fitting across desktop, Files and the mobile launcher. Keep a readable
9px floor; exceptionally long names expand on interaction in Files and the mobile launcher.
Desktop captions stay fixed on hover, selection and focus, with their full name available in the
native tooltip and accessible label. Text selection plates are removed while glyph highlighting
and keyboard focus remain visible.

### D37 — EveryOS updates without redundant password confirmation

Use the authenticated, unlocked administrator session to authorize explicit EveryOS version
installation. Remove the additional EveryOS password field and reauthentication from the web
panel, CLI installation payload and API. Keep current server permissions, CSRF, user-only agent
policy, actual Linux privilege checks, signed release validation and verified fresh local safety
backups. This does not grant unattended installation or alter Linux sudo verification lifetimes.

Accept an optional bounded legacy password field without using it, so a cached older client can
complete an upgrade. New clients do not send it. Authentication, session unlocking and backup
restoration retain their existing password requirements.

### D38 — Live application folder and dismissible operation notices

Expose Store-managed installations as a built-in folder backed by the existing permissioned
`/apps` list. Do not relocate host packages or Docker data, create executable shortcut files or
invent endpoints. Use real published web ports with loopback restrictions; unavailable/stopped
and simulated applications open management details. Reuse existing catalog image proxies,
caption fitting, selection geometry and lifecycle controls.

An optional desktop-preference marker adds the shortcut once for existing accounts while
preserving custom layouts and explicit later removal. App entries remain derived from real
installations rather than persisted per-user copies, so removal cannot leave stale launchers.

Dismiss notices by their job identity, keeping progress watchers mounted. Completion must
refresh installation state even when SSE is unavailable. Hide only presentation, preserve job
history/audits and show the next operation's notice independently.

### D39 — Applications in Files without a fabricated filesystem directory

Keep the same live managed-application collection under the localized Applications name across
the desktop, launcher, Files Favorites and the home view. Embed the existing application panel
in Files rather than creating executable shortcuts or relocating Docker data. Persist the
window's place independently from its ordinary root/path; navigation returns to real files.

The home entry is a separate native UI item, not a FileEntry or filesystem path. Exclude it
from rename, clipboard, trash and drop handlers, and preserve an owner's physical folder with
the same name. The existing apps permissions and server lifecycle checks remain authoritative.
Retain the production hourly signed-release monitor and verify its timer-driven notification
behavior. About displays that cadence and the actual last remote check.

### D40 — Managed application shortcuts and shared lifecycle confirmation

Persist installed-application shortcuts in the existing app-ID preference fields as
`everyos.installed.app-<installation UUID>`. Resolve only those IDs against the permissioned
live installation list; store no launch URL, port, executable or catalog code in preferences.
Built-in launcher defaults stay unchanged. Clear installation metadata between sessions and
only prune missing installations after a successful listing, preserving shortcuts when offline.

Resolve current ports again on activation. Reserve a browser tab during the user gesture for
a known running host web app, detach its opener, then navigate after the fresh listing. Close
the tab if the session changes, locks or loses permission. Other states open Applications details
without automatically starting containers. Both the folder context menu and management cards
share lifecycle confirmation and the existing server jobs. Shortcut capacity and duplicate checks
apply before persistence, and removal of the application cleans up its derived shortcuts.

### D41 — Capability-driven Home Assistant controls and room isolation

Expose a fixed, typed service/field manifest rather than generating executable actions from
remote Home Assistant service descriptions. Registered services, entity feature flags, color
modes, numeric bounds and choices jointly determine sanitized controls. Re-read those inputs
before every command and validate the requested setting against the fresh descriptor; existing
scope, permission, audience, session and audit checks remain authoritative. Keep setting payloads
out of audits. Unsupported custom integrations open the original authenticated Home Assistant
interface without transmitting its stored token to the browser.

Editors keep unsent drafts separate from reported device state and require Apply. Split a physical
device's allowed entities by effective area before making cards; an entity's area override must
not bring another room's siblings into its details. Paginate room-sorted cards and preserve filters.

### D42 — Live release state and recovery of missed version notifications

Publish verified release snapshots on a fixed `release` event topic requiring `system:read`,
using the existing session-checked multiplexed stream. Reuse the monitor and signed release cache;
never infer an available release from unverified notification text. Retain read-only polling and
cancel older reads when a live or manual result arrives.

Own notification subscriptions at the authenticated shell rather than the optional bell module.
Recover unread, unresolved version notices on reconnect/visibility/network restoration and with
a bounded polling fallback. Deduplicate seen version IDs per session and preserve toast/mute
preferences and server read/dismiss state. Keep late events/requests from previous connections
or sessions out of the active state. Do not change remote-check frequency or install automatically.

### D43 — Per-account agent runtimes and native chat

Use fixed repository-owned, digest-pinned official Hermes/OpenClaw templates through the existing
managed-application service and agent policy. Do not add shell/install-script operations. Keep
new runtimes per account, loopback-only, with persistent owned app data and no host mounts/socket.
Generated deployment keys are encrypted; Compose's literal-secret classification is acknowledged
only for these trusted templates. Inline configs are read-only and materialized in verified tmpfs;
they do not invalidate backup eligibility of otherwise exclusively owned app-data mounts.

Require application management plus terminal access even with tools disabled, since the upstream
runtime can perform agent actions. Offer explicit external connections without adopting or
modifying them. Keep each owner's sealed chat history separate, forward only bounded fixed chat
requests, and re-check session permissions during streams. Persist only completed turns; abort
on lock/disconnect and never retry automatically. Do not claim that stopping undoes tools or that
deleting local history clears upstream memory. Label development simulator state as unverified.

Use Linux AMD64/ARM64 runtime smoke checks with real official containers and a disposable fake
provider to verify template compatibility and tool disabling without paid calls or personal data.

Existing native agents are detected/imported with two fixed read-only operations executed as the
bound Linux account, even when sudo is active. Only known layouts/executable locations are probed;
no root file reads, arbitrary paths, commands, executable config imports or service changes.
Review import choices against a settings fingerprint. Seal copied credentials/history, cap imports,
preserve source-ID deduplication, and never overwrite EveryOS conversations already continued.
Read current SQLite active transcripts (bounded zstd) and legacy text JSONL without migrations.
Scrub known credentials across streamed delta boundaries and imported messages.

### D44 — Five-minute signed release checks

Supersedes the hourly cadence in D34, D39 and D42. An hour-long discovery delay left published
releases unannounced for up to an hour, and the per-check cost is one small signed `release.json`
download. The monitor now checks remotely every five minutes with the same one-minute cache tick,
15-minute failure backoff, signature verification and shared manual-check timestamp. A pushed
notification would need a relay service outside the host; EveryOS does not add one. Discovery
still never installs an update.

### D45 — Agent-reported chat failures and Open WebUI task filtering

Show the reason an agent itself reports for a failed run (its stream `error.message`), redacted for
the configured keys, stripped of control characters and capped at 300 characters, instead of a
generic system error. The reason only goes to the owner of that agent connection. Raw HTTP error
bodies stay hidden. A `finish_reason: "error"` stream is a failure even after fallback text.

Open WebUI sends background title/tag/follow-up generations through the same chat API as
single-turn "### Task:" prompts; on a real host they outnumbered chats seven to one. Import skips
them and Hermes's text-less tool-call steps, scanning up to 200 sessions. Import removes earlier
copies of tasks that have only their imported prompt and answer. It refreshes imported copies still
at the source timestamp, since continuing a chat in EveryOS moves that timestamp.

### D46 — Local models and a private network for EveryOS AI apps

Add `local` as a third chat target: a direct, tool-free chat with an OpenAI-compatible server,
sending a key only when one is set. Discovery stays read-only and loopback-only: default ports of
common servers, ports of matching processes from the agent's socket list, and official server
images among containers. Model management only addresses discovered Ollama servers by id.

Install at most one system-wide EveryOS Ollama as a repository-owned built-in app: models are large
and shared, chats stay per account. GPU acceleration is offered only for hardware Docker reports
and reuses the application `devices` risk with administrator approval; built-in reconfiguration may
accept exactly that risk. Raise image pull and job deadlines for multi-gigabyte model servers.

A container cannot reach another project's port published on 127.0.0.1, and catalog networks stay
blocked. Let only EveryOS's own AI templates request an agent-created internal network with an
ownership label, injected after validation. Servers listening beyond loopback remain reachable from
managed agents through `host.docker.internal`. Downloads and deletions on an Ollama EveryOS did not
install need an extra confirmation, since other applications may depend on its models.

Settings become an overview of assistants plus a four-step setup wizard; details are split into
Connection, Model and Advanced. Plain-language copy replaces gateway/API-model jargon.

### D47 — Plain-language behavior settings for local models

Small local models answered without any system message and with server-default sampling, which
made them drift between languages and invent facts. Send every local chat a system message
(template or user instructions, a length hint and an explicit language rule) and sampling settings
expressed as human choices: creativity, answer length, conversation memory and repetition. Store
them with the sealed local settings; saves that omit them keep the stored ones, and agents never
store them. Use Ollama's own chat API for Ollama servers so memory and repetition apply, and
OpenAI-compatible parameters elsewhere. Offer a non-persisting **Try it** on the saved model, and
warn below 4B parameters instead of pretending settings can fix a model that is too small.

### D48 — Switching chat models per assistant, and a chat widget

The owner wants to see and switch the model behind every chat. Each runtime offers a different
dependable route, so EveryOS uses the one each documents instead of one lowest-common mechanism:
local models change the account's saved model; Hermes (managed or found on the host) lists its
authenticated providers through `GET /api/model/options` and runs a turn on another model when
the request names `model` and `provider`, leaving its `config.yaml` untouched; OpenClaw's
`x-openclaw-model` header is limited to models already in its catalog, so an OpenClaw EveryOS
manages is reconfigured and restarted after a confirmation, and one it does not manage is left
alone. Only a model the agent just listed is accepted. Answers record the model asked for, so a
switch inside a conversation stays visible. Favorites and the archive are per-conversation columns
and exclusive. The `ai.chat` widget calls the permission-checked assistant routes directly, so the
widget manifest allows an empty `dataSources` list for interactive widgets.

### D49 — Home-server essentials: power, disks, external channels, app settings

The production review found five gaps for a home server, implemented in one release.

**Power.** Restart and shutdown are typed operations (`power.control`), never a generic command:
the agent asks PID 1 for a transient timer that runs `systemctl reboot|poweroff` 5 s later, so the
API can answer and audit first. The account password, the action name and the blocker list guard
it; an EveryOS update in progress cannot be overridden. Restart-required uses the distribution
marker and the kernels in `/boot`, because the hardened units cannot see `/lib/modules`.
The waiting screen compares an opaque digest of the Linux boot ID across the two authenticated
power responses. This works across clock corrections and suspended browser tabs. A temporary
network failure or an API restart during the same boot cannot complete the wait. The public
health endpoint remains free of host identifiers.

**Disks.** Mount only volumes on disks without any system mount, only known filesystems, only
under `/srv/everyos/disks/<uuid>`, never format or repair. Mounting through systemd mount units
(in `/run` or `/etc`) makes mounts host-wide and lets systemd own boot-time mounting with
`nofail`; `nodev,nosuid,noexec` always apply. Files reaches disks as the person's Linux account
(the account worker reads its own mount table), so Linux permissions keep applying; filesystems
without Unix permissions belong to the mounting administrator's Linux account, as a desktop
automounter would do. The API never gets write access to the disks.

**External channels.** ntfy, Telegram, e-mail (SMTP through nodemailer) and webhooks (Discord,
Slack, generic JSON) are notification providers. Anything that works like a credential (tokens,
topics, webhook URLs) is sealed and never returned. Texts are rendered on the server in the
channel's language; personal notifications never leave the app; a burst limit caps each channel.

**App settings and updates.** Keep the inputs, definition and fingerprint of each installation
so its settings can be changed and a newer catalog definition can be offered with the kept values.
Detection compares catalog definitions only (no registry polling, as the owner chose); older
installations are adopted only when their inputs reproduce the stored Compose file exactly.

**Mobile.** The notification center and the power actions are available in the mobile shell.

### D50 — Plugged-in disks, Google Drive and live transfers

**Disks come and go live.** The agent watches `/dev/disk/by-uuid` (inotify, a stream operation)
instead of the API polling `lsblk`; the API re-lists on each debounced tick and pushes listings on
a `disks` event topic. A new disk is announced and drawn on the desktop, but it is mounted only by
an administrator's click: mounting as root without anyone's decision would give FAT files no
owner. "Remembered" disks reuse the boot unit with an extra `WantedBy=` on the filesystem's device
unit, so systemd itself mounts them whenever they are plugged in and releases them when they go;
EveryOS runs no hot-plug handler of its own.

**Google Drive with the owner's own client.** Full Drive access for the public needs Google's
verification and a security assessment, so every server registers its own Desktop-app OAuth
client. Consent uses PKCE and a loopback redirect: automatic when the browser runs on the server,
a pasted address elsewhere (Google retired the copy-a-code flow). Each person connects their own
Drive; refresh tokens are sealed per person and only EveryOS's API talks to Google.

**One transfer model for every view.** Server copies are jobs with bytes, totals, a smoothed speed
and time left, streamed per person on a `transfers` topic; browser uploads report into the same
client store. The menu bar, dock shelf, pulse, Files and the phone header are views of that store,
so they never disagree. The pulse moves into the free middle of the menu bar instead of covering
modules, and a storage item with nothing to show takes no room.

### D51 — Complete locales with on-demand browser resources

Turkish remains the typed source; English is the product default and fallback. English, German,
Spanish, French, Italian, Japanese, Korean, Russian and Simplified Chinese implement the complete
source tree. Locale identifiers come from `SUPPORTED_LOCALES`, including API validation, agent file
operations and external notification channels. Regional catalog keys and Intl tags are explicit
mappings.

The server imports all resources through `@everyos/i18n`; browser runtime imports use
`@everyos/i18n/client`. Only English is bundled eagerly. Each other locale is a separate dynamic
import, and initial rendering waits for the stored language, or the browser's language when nothing
is stored. Concurrent requests for the same resource share one download. A later choice supersedes
earlier requests, and a failed download keeps the current language and stored preference so choosing
it again can retry.

Translation types require every source key and permit extra CLDR plural categories. Tests check
required plural forms, interpolation names, nonempty strings, language names and browser loaders.
Home folder names are selected at creation; a later locale change preserves existing names.
See [Internationalization](i18n.md) for editing and verification.

### D52 — Files dropped on the shelf are temporary

Files dropped on the pulse shelf from a computer used to land in Downloads and stayed there when
they left the shelf. They now wait in a hidden `.everyos-shelf` folder of the EveryOS home, which
the API serves directly in production too, so no agent operation is involved. Moving one into a
folder keeps it; removing it from the shelf, clearing the shelf or dragging it out of the browser
deletes it for good instead of putting it in the trash. A drag out deletes on the server after the
download completed (`discard=true`), because the page cannot know when the browser fetched it; the
session cookie is SameSite=Strict, so other sites cannot trigger that GET. Files the stored shelf
has not listed for an hour are tidied away, and the folder is left out of search and home backups.
Files referenced from Files windows are never deleted by the shelf. The old upload destination
stays in the `pulse` schema, unused, so stored preferences remain valid.

### D53 — Desktop apps run in an opaque-origin sandbox, authorized per call by the server

Third-party and official desktop apps are static bundles that run in `<iframe sandbox>` frames
without `allow-same-origin`, loaded from per-version capability URLs (`/app-runtime/<key>/…`) with a
`sandbox` CSP and no remote code. The owner reaches EveryOS by IP over plain HTTP, where neither a
second port (cookies are not port-isolated) nor a subdomain gives a separate site, so the opaque
origin is the isolation boundary. Apps talk to the desktop over a versioned `MessageChannel`
protocol; the desktop forwards privileged calls with a per-instance token and the server authorizes
every call against the installation's granted capabilities and the user's role. Packages are signed
`.eosapp` archives verified on the server against registry-signed publisher keys; `dev.everyos.*`
belongs to the pinned official registry. Official apps live in this repository; the community
registry is a Cloudflare service. The feature ships in one release (see
[App SDK architecture](app-sdk/architecture.md) and [acceptance](sdk-release-acceptance.md)).

### D54 — The official SSH app exports private keys only as protected OpenSSH files

The SSH Keys app requires a matching export passphrase before the desktop asks the person to
approve the key's fingerprint. This keeps an explicit private-export feature without a plaintext
export option in the official interface. The SDK retains its documented optional unencrypted
export for other authorized window apps; every private export still requires desktop confirmation.

The app has no app-storage or file-picking permission. Drafts and passphrases remain in memory,
and passphrase inputs clear before export and on cancellation, suspend or permission changes.
Names and comments are stored in the existing user vault, where private keys are encrypted by
`SecretBox`. Public-only deletion has an app-requested EveryOS confirmation; private-key deletion
uses the desktop's mandatory fingerprint confirmation. The app does not read host private keys.

OpenSSH's askpass reader accepts at most 1,023 bytes and terminates on line breaks, so protected
export validates the full UTF-8 passphrase length and rejects NUL, CR and LF. Generation is async,
and one crypto slot per API service bounds generation and protected exports while metadata reads
remain available. See [SSH key SDK contract](app-sdk/ssh-keys.md).

### D55 — The official catalog contains 29 apps

On 2026-10-24 the owner kept SQL Client, Video Player, Image Viewer and Gallery among the
remaining apps, and removed API Client, Music Player, Wallpaper Studio and Icon Studio. Their
unimplemented scaffolds and catalog entries are removed. The already implemented 25 apps stay
in scope. The one-complete-release policy now covers 29 apps; appearance and network SDK
capabilities remain available to third-party apps. No existing host app or service is removed.

### D56 — SQL text stays in the window; media state stores references

The official SQL Client uses the administrator's saved server connections and never receives
credentials. Connection id and row/timeout limits persist, while its last 30 successful queries
are replayable only within the current window. SQL literals, parameters and results may contain
sensitive information, so the app does not put them in ordinary app storage. The interface names
this session-only history and clears parameters/write authorization on replay.

The selected media apps persist approved handle ids, names/settings, album indexes or playback
positions rather than media bytes or temporary capability URLs. Gallery shards each album into
its own bounded value. Its deletion path locks and flushes the editor before deleting the key;
the kit's explicit flush waits for already outstanding writes too. Bounded SDK file reads enforce
`maxBytes` while consuming chunks because restored handle size may be unknown or stale. Videos
use native range streaming. Browser codec reports remain hints; actual decode errors are shown.

### D57 — Official distribution signs measured build evidence and verifies the complete catalog

The official release is built as one 29-app unit, with actual per-app tests and a committed exact
app/widget permission policy. Build jobs have no signing secrets. A protected release job verifies
all downloaded archives again, signs packages, the flat GitHub-compatible index and a separate
machine-readable report, and verifies the entire signature chain before publication. Development
CI uses ephemeral in-memory keys and an explicit development report that production verification
rejects. Private keys are not written to disk or inherited by source/test subprocesses.

The previous official index is verified against the registry pin before reuse. Its digest is
bound into the new report; sequence/version rollback, changed bytes under a published version and
revoked current versions are refused. Revocations survive subsequent releases. This keeps the
same version immutability promised to independent registries and prevents a complete fresh catalog
from silently clearing old revocations. Existing host services and release authorization stay
outside the build script.

### D58 — Official app manifests keep English as their fallback locale

On 2026-10-24 the owner explicitly chose `locales.default: "en"` in official app manifests.
This overrides the general project default for manifest metadata. All 29 manifests retain English
as fallback, with Turkish and the other complete dictionaries selected through the host locale.
The distribution gate enforces this declared default and all ten normalized text-key sets.

### D59 — Community enrollment is curated; publishing uses immutable signed snapshots

The owner chose `everyos.goktugceyhan.dev` for the separate Cloudflare Workers/D1/R2 community
service. The owner deploys it; the coding agent neither provisions remote resources nor handles
account tokens. Its own production registry key and verified deployed URL are required before
pinning the currently absent community anchor.

Email and namespace ownership are verified by the operator before a one-day enrollment invitation
is issued. There is no implied SMTP integration or automatic email verification. A domain-separated
Ed25519 proof binds the single-use invitation to a namespace and public key. Publisher tokens are
hashed, scoped and expiring; local CLI credentials use context-bound `SecretBox` encryption and a
permission-checked companion key. Recovery revokes previous tokens while retaining historical signing
keys. Automated package checks precede mandatory human review. Approved versions remain immutable.

D1 conditional batch transactions serialize enrollment, review and version publication. A
monotonic D1 pointer selects an immutable signed R2 index snapshot, so slower concurrent signers
cannot roll the catalog back. A storage/signing failure returns publication pending and preserves
the previous valid index; daily maintenance retries it. Revocations survive every refresh.
Initial publisher, artifact and version quotas bound Worker memory and the index. Artifact deletion
is left to a future coordinated retention design rather than risking deletion during submission.
See [community submissions](app-sdk/community.md) for the actual API, limits and owner deployment.

### D60 — Standalone archives and live community acceptance are separate release gates

The five public SDK packages are built as npm-compatible ESM/declaration archives without changing
private workspace manifests. Their report binds every byte to source/version provenance and both
SHA-256 and npm SHA-512 digests. Production signing uses a domain-separated OS release-key signature
inside the existing protected job; local qualification uses no production key. Every template must
install and run outside the workspace, with install scripts disabled, on both Linux architectures.
Only runtime directories enter the OS package; SDK/catalog artifacts and test reports stay separate.

The owner confirmed on 2026-10-25 that neither the community domain nor Cloudflare resources exist.
The release package job must fail until the real community anchor and current candidate-specific
live acceptance evidence are present, then independently verify the deployed index signature.
Local Miniflare/D1/R2 tests do not satisfy that live gate. Choosing a hostname authorizes local
configuration work; it does not imply that a remote service exists or authorize the agent to deploy it.

### D61 — Native package acceptance uses fresh hosted CI machines

The SDK release must exercise real ARM64 and AMD64 packages in addition to standalone archives.
A separate PR workflow owns fresh GitHub-hosted VMs for the six-scenario install/upgrade/restore
harness. It refuses self-hosted runners, pre-existing EveryOS state and fixture accounts, then
creates a private root-owned marker bound to repository/run/commit before any installation.
Package-input changes trigger the workflow too, so pinning the final community anchor cannot
silently retain qualification of earlier package bytes; manual dispatch is also available.
The shared host guard also retains the exact disposable local VM allowlist. This prevents the
qualification from adopting an owner's existing machine or services. Both package digests and
the actual architecture/environment enter the sanitized receipt. Production keys remain outside CI
qualification; only the real baseline's public signature and ephemeral candidate signatures are used.

### D62 — Public deployment inspection is separate from live community acceptance

The owner gets a read-only command for the fixed community origin using an independently retained
public key. It requires production health and matching discovery/public-key endpoints, then verifies
the current signed community index. Public DNS checks, byte/time budgets and disabled redirects keep
the probe on exact HTTPS endpoints. Failures expose only the failed check, never response bodies.
The resulting deployment report cannot satisfy the six-step human-reviewed lifecycle receipt.
Release preflight retains the missing-anchor/live-evidence gates before repeating deployment checks.
The first Worker deployment uploads both required secrets with code via `--secrets-file`, avoiding
dependence on an already-existing Worker version. Production setup and secrets remain owner-managed.

### D63 — Local development serves real signed official app builds

The built-in production index is a GitHub release asset and does not exist before the first SDK
release. Local development must therefore build the actual official apps with `official-apps:check`
and serve the verified artifacts on loopback. Its registry and publisher keys are ephemeral; no
production signing credentials are required or passed to the build. Only the generated public
anchor is loaded from `.dev/official-app-registry.json`, and only in development mode. Explicit
operator configuration has priority. Production ignores the file and retains its pinned trust.

The development server serves a fixed in-memory allowlist of the signed index and its app assets,
never a general directory tree. `pnpm dev` owns its lifecycle; `pnpm dev:apps` supports an already
running stack. Standalone helpers yield when a new development process replaces their anchor and
remove only their own generated build. Normal API sync and package verification remain enabled.

### D64 — Refresh pending HTTP checks without weakening server rate limits

A first scheduled monitor check can overlap the person's manual check. The server keeps its
ten-second manual rate limit; the interface must still show the scheduled result without waiting
for its ordinary thirty-second refresh. While the selected monitor is pending, refresh after one
second, waiting for current list/history reads to settle before starting another refresh. Return to
thirty seconds once the monitor leaves pending, and stop polling while suspended or unauthorized.
History also follows the selected monitor's last-check timestamp: parallel list/history reads may
straddle completion, so a new timestamp requires a fresh history read even when the id is unchanged.

Browser acceptance uses a distinct Code Editor project directory for each attempt, so replaying the
serial suite cannot turn an earlier HTTP Monitor failure into an unrelated directory conflict. CI
also keeps regular and plain-HTTP browser output in separate directories; the second run must not
erase the first run's failure traces.

### D65 — Move the community origin without breaking installed clients

The owner acquired `everyos.net` and selected Cloudflare DNS. The canonical community origin is
`https://registry.everyos.net`; `https://everyos.goktugceyhan.dev` remains a direct custom-domain
alias on the same Worker. Keep the existing D1, R2, secrets and Ed25519 trust anchor. Do not redirect
authenticated publisher requests: the CLI refuses redirects and encrypts credentials for an exact
origin. Existing credentials can continue using the explicit legacy origin; new credentials use the
new default. The OS and standalone CLI default to the new address.

Preserve the historical lifecycle receipt and its original review date/origin. A separate read-only
proof verifies production health, discovery, public-key continuity and byte-identical signed catalogs
on both domains. The release gate accepts the historical origin only with a complete, fresh migration
receipt for the exact origins and pinned key. This grants no new human review, submission approval
or lifecycle acceptance, and does not relax the candidate-version or thirty-day freshness gates.

### D66 — Respect a new focus target while Quick Settings finishes closing

Radix restores focus from a closed popover on a deferred task. After Escape, a person can select
an application input before that task runs; restoring the trigger then steals keyboard input and
can reopen Quick Settings on Enter. Preserve a connected focus target outside the closing content,
while retaining normal Escape restoration when focus has returned to the document body.

A browser regression holds the close task until another app input is selected, verifies focus and
real shell exit, and separately checks ordinary keyboard restoration. The existing terminal tests
and terminal client remain unchanged. SDK packages advance together to 1.0.1 so the new CLI
registry default does not reuse already published 1.0.0 archive versions.

## Process controls use the supervisor

The process inspector delegates Stop, Restart and Reload to the process's verified systemd service or Docker container. It does not replay command lines or expose raw PID signals: command arguments are not a reliable restart specification, PID reuse can target an unrelated process, and existing supervisor policy must keep protecting EveryOS and remote access. Independent processes remain inspectable with a visible explanation for unavailable controls. See [processes.md](processes.md).

## Process explanations are isolated diagnostic tasks

A process explanation has a bounded, fresh host snapshot and a single purpose. Continuing a
normal chat lets prior context and user chat personas obscure the selected process, and creates
unrelated saved conversations. A dedicated authenticated endpoint now validates the process
identity and locale, rereads the snapshot and sends a task-specific system message plus one data
message. It shares connection selection, secret redaction and busy limits with normal chat while
keeping its history and sampling policy separate. A busy assistant remains configured; UI status
must not treat its own in-flight request as a missing connection.

## 2026-11-02 — Scoped video opening and mixed-media gallery

The official Video Player is the default opener for supported video names in Files and on the
desktop when its official installation is active. A host-only queue binds an explicit file
selection to its window, app, session and one-use request for sixty seconds. App window state
contains only a request identifier: it cannot authorize a file path. Before the frame receives
initial or reopened state, the host resolves the matching selection through the existing
permission-checked SDK grant route and supplies read-only persistent handles. A forged, expired
or restored request creates no grant. Grant audit events contain no paths or media URLs. The
existing picker stays unchanged. The following decision replaces the unavailable-player fallback.

Gallery 1.0.1 indexes images and videos together, retains the existing album storage format and
image size limit, and streams video previews without copying bytes into album state. Folder,
item, page and metadata budgets still apply. Revocation and suspension discard the preview;
short-lived media URLs are refreshed without persisting them. Video playback uses browser
decoders, with the existing localized unsupported-codec explanation. Vite forwards the same
scoped media endpoint and byte-range requests as the production API. Video Player 1.0.1 handles
initial and subsequent file-open messages without reopening the picker or discarding playlist
references when a list is full.

## 2026-11-03 — Missing video player opens installation details

Opening a video with no active official Video Player now opens that app’s official installation
details in the App Store. It does not download the file or install an app automatically. The store
removes the navigation request when its dialog closes, reads fresh catalog and installation records, and keeps registry
identities aligned before showing its existing permission-aware dialog. The request carries no
file location and grants no access. Downloading remains an explicit **Download video** context-menu
action in Files and on the desktop; mixed file selections keep the generic download label.

## 2026-11-03 — Default official file associations

Files and desktop items now share an explicit suffix/name-to-app table for formats the official
viewers and editors actually read. An absent official app opens the same registry-bound installation
details used for Video Player; there is no automatic install, file grant to the store or download.
An installed app receives the existing one-use, session-bound read-only file handoff. This avoids
adding a second file permission system or trusting paths in serialized window state.

PDF, Image Viewer, Text Editor, Code Editor, Markdown Editor, JSON Studio, Calendar and Whiteboard
consume initial and reopened handles through a repository-shared hook next to Video Player's file
handoff helpers. The public SDK is unchanged. Delivery waits for recovery/engine readiness, consumes
each request once and uses each app's existing bounded loading path. Markdown keeps its unsaved
changes confirmation, calendar files open the import preview, and Whiteboard flushes the current
board before importing. Changed official packages advance to 1.0.1 rather than changing published
1.0.0 content. Formats without a compatible app retain their existing behavior.
PDF session teardown is awaited before the next document uses pdf.js’s shared worker; a pending
loading-task destruction otherwise rejects a second document in the same window.

Official file handlers require app version 1.0.1 or newer. An active 1.0.0 installation cannot consume
the handoff and opens its Store update details instead of an empty app window. The Store retains
the existing registry-bound update and permission flow; no file grant is created before updating.

## 2026-11-03 — Built-in ZIP operations through scoped file views

ZIP is a core Files capability rather than a separately installed desktop app. Both desktop and
Files actions use the existing transfer service. File data crosses only the caller's personal or
linked-account file view; no shell command or privileged archive process is introduced. A bounded
random-access adapter reuses an opened account download for central-directory reads. Cleanup
calls remain authenticated but can release owned transfers after cancellation.

ZIP decoding validates the complete namespace before creating a staging tree and verifies CRCs
or AES authentication before individual uploads commit. Staging cleanup has its own UUID-restricted agent operation,
`files.archive.discard`, with strict input/result validation, `files:write`, a timeout and normal
agent policy/audit checks. It is not a general permanent-delete endpoint and is not exposed as an
HTTP route. Existing destinations are never intentionally replaced. Compression uses bounded,
space-checked API scratch storage before the normal upload commits the final ZIP.

The implementation uses pinned [zip.js](https://gildas-lormeau.github.io/zip.js/) for reading,
writing and encryption. Its native JavaScript build runs in the API without external worker or
WASM files. The reader adapter bounds metadata allocations before reading and uses scoped 48 KiB
file ranges. Authentication must succeed before the extraction stream ends, so a failed CRC or AES
tag cannot commit plaintext. New password-protected archives use AES-256; legacy ZipCrypto is
accepted only for reading compatibility. Passwords stay in the in-memory task and are never
included in transfer records, URLs or audit details. File names remain visible in encrypted ZIPs.
No standalone SDK or official app interface changes.

## Office editors and legacy import (2026-11-03)

The owner's Office request expands the official catalog from 29 to 31 apps: Word Editor
(`dev.everyos.word`) and Spreadsheet Editor (`dev.everyos.excel`). This supersedes D55's catalog
count; all apps still ship as one complete official catalog with exact permission coverage.
Both new manifests default to English and request only `files:pick` and `files:save`.

Use pinned BetterOffice 0.5.1 browser engines for DOCX/XLSX, the official SheetJS CE 0.20.3
tarball for BIFF XLS import and a pinned, unmodified 0BSD JSDoc reader for binary DOC import.
The latter has source/hash/license provenance in `packages/office-core/src/vendor/legacy-doc/`.
No host office service, external document upload or extra filesystem permission is introduced.
Legacy imports save modern copies and preserve their originals. DOC text stories that cannot
retain spatial layout are appended under localized headings. Unsupported layout/drawings can
change; password-protected documents and native DOC/XLS writeback are not advertised.

EveryOS app frames have opaque origins. Module workers cannot run in them, so the pinned
0.5.1 editor engines explicitly use their supported in-thread open mode. Their bundled WASM
and fonts load through the existing signed asset path. The separately bundled classic import
worker uses the existing SDK blob-worker facility and a 15-second lifetime. Keep the frame
sandbox and CSP unchanged. Revisit the engine's open mode before upgrading to 0.6, where the
upstream compatibility flag is scheduled for removal.

A shared private office-core package validates containers (20 MiB input, 64 MiB expanded,
4096 entries, checked CRC, no XML entities or encrypted entries), owns file grants, serializes
open/save operations and preserves unsaved state after cancelled/failed writes. It never adds
host operations. All native controls are localized in ten languages. Engine controls are complete
in Turkish and English; upstream translations and English fallback cover other locales.

The DOCX writer requires SHA-256 even on plain HTTP LAN origins without SubtleCrypto. Word
bundles pinned @noble/hashes 2.4.0 and installs a digest-only SHA-256 adapter in its own isolated
frame only when the native API is absent. Unsupported algorithms reject; native WebCrypto is
left intact. Document IDs use getRandomValues so both Office apps also open on HTTP. CI runs
the actual Office open/edit/save flows through an untrusted HTTP host name.

## Built-in file-based Linux backups (2026-11-04)

The owner chose file-based full Linux backup rather than bootable disk images. Extend the
existing built-in Backups app, not the official catalog. Use the native BorgBackup 1.x CLI
(minimum 1.2.5, recommended 1.4.5) for incremental deduplicated repositories, optional encryption
and Linux metadata preservation. Do not implement a second archive/encryption format or expose
a generic shell command. Borg 2 is not CLI compatible and is rejected.

The privileged agent owns dedicated marked repositories under root-configured or managed-disk
destinations. Bind plans to filesystem identity, exclude backup/virtual/bind mounts and stage
restore into a fresh private directory. No existing service is stopped, no live root is replaced,
and no foreign repository is adopted. The unprivileged API seals passphrases per plan; the fixed
agent invocation uses an anonymous password pipe. Detailed capture scope belongs in encrypted
archive metadata. All actions require administrator backup permission, normal Linux sudo policy
and audit records without secrets. Native Tasks provide unattended scheduling with current-owner
permission checks; session-only sudo grants do not authorize unattended jobs.

A successful capture includes a full archive data check. Capture warnings remain visible even
if a subsequent checksum check passes. Automatic retention is opt-in and applies after successful
verified capture. Recovery is a real file extraction; offline filesystem/bootloader recovery and
application-consistent live database snapshots are outside this file-copy screen. Keep the existing
consistent EveryOS SQLite/app-data format and explain the distinction. See [the operational
guide](linux-backups.md) for preparation, limitations and isolated fixture validation.

## Explicit BorgBackup dependency installation (2026-11-05)

The owner requested an Install action directly in the backup screen when Borg is absent.
Use a fixed `backups.linux.install` streaming operation with system administrator permission,
existing Linux sudo policy and strict empty agent parameters. The API reauthenticates the owner,
requires explicit confirmation and persists installation phases/outcome in private instance state.
No generic package or shell installer is exposed. Reuse the APT manager's noninteractive safety
options, pin the running EveryOS package version and select a compatible fixed Borg candidate
from configured repositories. Never add a repository or install an old/unsupported Borg version
silently. Verify the executable after installation and refresh a previously negative executable
lookup so it becomes available without a service restart. Normal development mode cannot mutate
host packages; tests use explicitly marked simulator data and mocked package tools.

## Linux backup plan lifetime is separate from archive lifetime (2026-11-05)

Plan enablement is persisted independently of its schedule. Pausing keeps the schedule and sealed
repository passphrase, blocks new captures, and leaves archive verification/recovery accessible.
The linked task is paused as well, and resuming preserves its custom cron expression. An active
capture is stopped only through the explicit cancellation action.

Removing a plan is a password-confirmed configuration operation. It removes only that plan and
its linked task/credential; it never invokes Borg or deletes on-disk data. The dialog explains
that these archives leave the EveryOS UI, identifies their retained repository, and asks users to
keep their original encryption passphrase for Borg recovery. Reject removal of a running plan
instead of implicitly cancelling it or losing configuration while work is active. Retain history
and audit records. Users who want to keep EveryOS recovery access should disable the plan.

## Host package hooks require the real module and boot filesystem (2026-11-06)

`ProtectKernelModules=yes` masks the module tree inherited by package maintainer scripts and
can cause incomplete kernel installation or incomplete initramfs generation. Remove that policy
only from the two privileged package executors; retain the API sandbox. Do not filter kernel
package names as a substitute, because ordinary packages can also trigger initramfs regeneration.
The executor independently verifies its live mount view and dpkg state before mutation. Refuse an
unsafe environment instead of repairing global package state or boot images automatically.
Preserve unfinished release recovery transactions when refusing and block replacement requests.
Existing services need an idle, administrator-controlled namespace replacement before safe use;
an on-disk unit change alone cannot fix their running namespace. See [updates.md](updates.md).

## Shared, user-owned desktop and Dock links (2026-11-10)

Keep custom shortcut metadata in a separate per-user preference instead of duplicating it in
desktop items and Dock pins. Both placements reference one bounded record, so edits are immediate
and consistent and deleting the last placement removes the record. Legacy native shortcuts need
no migration. App targets delegate to the existing launcher and underlying permission checks;
explicit URL overrides remain links rather than pretending to be window-manager applications.

Discover Docker applications through existing read-only listings. Preserve a managed application
identity when its proposed URL is unchanged so later port changes are resolved by the launcher.
Other containers contribute only bounded presentation labels and published ports. Strip query
tokens from label hints, mark simulation, do not infer live links from it, and allow manual edits.
Use existing owned raster uploads for icons, and browser-side image loading for remote URLs;
adding an API image proxy would introduce unnecessary server-side network access. Keep URL and
image protocols restricted and leave security audit details free of user URLs and image content.

## Independent official app publication and unattended updates (2026-11-08)

Keep the existing signed official discovery URL for installed clients. Publish complete tested
catalogs as separate app tags outside GitHub's OS latest channel, with immutable package URLs;
advance only the discovery index after checking uploaded bytes. Retain prior catalogs, protect
OS assets, share the publication lock and derive sequences from the previous signed catalog.
Preserve downgrade/immutable-version checks across both publishers. A dedicated endpoint can
replace the compatibility mirror later; it is not required to update existing clients manually.

Automatically update only active official installations with unchanged capabilities and no live
window/widget, using the existing verifier/installer. Reserve idle apps during downloads to close
the open/update race. Never elevate a capability or impersonate an administrator. Emit audited,
localized results and refresh runtime metadata in visible desktops, with polling recovery.
These client-side automatic behaviours require one initial EveryOS upgrade; independent app
publication and older clients' manual app updates do not.

## Independent remote access providers (2026-11-11)

Keep Tailscale's existing LocalAPI diagnostics and Serve paths. Add a provider-neutral facade in
the API and small host drivers in the system package, with explicit typed agent operations. Both
Tailscale and NetBird may be installed and connected; selecting a settings tab is not a global VPN
switch. Serialize host transitions and require acknowledgment before starting a second tunnel.
Warnings describe observed DNS/routes/default routes and unreadable state without automatically
changing another provider. Correlate routes to actual interface addresses; do not mistake NetBird
advertisements or empty DNS groups for effective client policy.

Use headless auth/setup keys over stdin without retaining them in EveryOS. Save only public desired
settings and apply them on explicit Connect. Install fixed signed APT packages after existing boot,
module and dpkg safety checks; use reviewed public key pins rather than curl-to-shell installers.
Installation belongs to the agent, so an HTTP disconnect cannot interrupt package configuration.
See [remote-access.md](remote-access.md) for permissions, contracts and verification limits.

## Public APT metadata under a private agent umask (2026-11-12)

Keep the privileged agent's `UMask=0077`. Explicitly set `0644` on verified public VPN signing keys
and source files through their descriptors, and `0755` only on directories created for this setup.
Changing the process or unit umask would expose unrelated private state. Stage complete files and
publish without overwriting an existing path. On retries, repair restrictive permissions only for
the dedicated EveryOS source/key pair after checking exact content, pinned digest, ownership,
regular-file type and single link. Preserve administrator files and existing directory policies.
Test this with a separate process running the production umask, including a private-file probe.

Classify failed APT refresh output into static, localized reasons. Never forward raw diagnostics
from private source/proxy URLs to the browser or logs, and never bypass repository authentication
or automatically disable another repository to make installation succeed.

## Reopenable VPN credential input on Linux (2026-11-12)

NetBird's setup-key file and Tailscale's auth-key file readers open `/dev/stdin`; Linux cannot
reopen the Unix socket supplied by Node/libuv's `stdio: "pipe"`. Keep credentials out of argv,
environment and persistent storage. A fixed helper using the already-required Python 3 standard
library reads the bounded key from stdin, supplies a sealed anonymous `memfd` as fd 0 and `exec`s
the allowlisted VPN executable. This avoids named temporary key files, new dependencies and
detached processes. The existing mutation timeout/abort still targets the same process. Fail
closed with a static transport error if the runtime cannot create the memory descriptor.

Linux-only integration tests exercise actual child processes: reproduce the original socket
reopen error, reopen the replacement descriptor, require no filesystem links, verify mode 0600
and write seals, and check that the key is absent from argv. Adapter tests cover secret-free
invocation and static error categories. No real provider account or host tunnel is used.

## Distinct VPN exit roles and explicit reconnection (2026-11-12)

An exit-node server need not consume an exit node. Keep `defaultRoute` for outbound VPN routing
and add nullable `advertisesExitNode` for server advertisement. Read Tailscale's shared status and
preferences once; positive approved-self evidence also establishes advertisement. Missing telemetry
stays unknown, and advertising is not counted as a competing outbound default route. NetBird's CLI
does not expose a reliable advertisement flag, so do not infer it from opaque network identifiers.

Use a bare Tailscale `up` after targeted `set` on an enrolled node: any extra flag, including timeout,
disables the upstream bare-up shortcut and can trip the non-default-settings revert guard. Preserve
the external command deadline and reject unnecessary enrollment keys before editing preferences or reauthenticating. Never reset
SSH, advertised routes, exit-node preferences or provider identities to make a connection succeed.

NetBird skips flag application when already connected. Make the resulting reconnect explicit in
the confirmation screen and preflight CLI compatibility before disconnecting only that provider.
Treat upstream ignored-settings/session-ownership warnings as failures even with exit code zero.
Require conflict consent while another provider is connecting as well as connected. Public desired
configuration follows refreshed server state unless the user has an unsaved local draft.

## Built-in network storage and owner-mapped NFS (2026-11-22)

Network Sharing extends Files, UID account workers, typed agent operations, existing APT and
TransferService. NFS/CIFS use PID 1 mounts; SFTP is a bounded remote adapter and Quick Share a
capability-only browser route. Only lazy automounts participate in boot. Keep NFS hard semantics
for write integrity, bounding UI requests and outstanding worker work rather than force-unmounting.
External mounts/exports, Samba/SSH configuration and the unprivileged API are preserved.

AUTH_SYS permits client-supplied UIDs. EveryOS exports approved folders with
`root_squash,all_squash,anonuid=<creator uid>,anongid=<creator gid>` and explicit client networks.
This enforces the creator's Linux account boundary instead of allowing impersonation of another
server user. It intentionally does not provide transparent multi-user UID passthrough. Sources
are inspected as that UID and inode-pinned in a symlink-free bind helper outside the agent's
read-only home namespace. Samba still checks authenticated users' Linux permissions.

Quick Share grants no EveryOS session. Fragment tokens, hashed grants, private-network HTTPS,
one-time claims, quotas and live revocation scope its streamed access. Host configurations are
not silently recreated from restored API rows; owners explicitly reconcile them with valid local
bindings and sudo. See [Network Sharing](network-sharing.md) for recovery and qualification.

## Storage protection and inaccessible mount metadata (2026-11-29)

Keep device protection (`lsblk RO`, inherited by partitions), host filesystem mount mode and
metadata access failures separate. Public disk/storage telemetry stays in the privileged
agent; file access stays in account workers. Use PID 1's mount table and device numbers to
avoid reporting the root agent sandbox's read-only binds as host read-only filesystems. Poll
that table independently of udev so external mount/remount events are visible.

Never discard an inaccessible mount or substitute zero usage. Retain device capacity when
filesystem measurement fails, represent unmeasured values as `null`, and propagate that
contract through the SDK, monitor, widgets, alerts and Disk Explorer. Kernel device `RO`
detects exposed hardware protection but cannot identify whether it originated in a physical
lock or software. List external volumes in Storage without adopting them or exposing new
Files roots. Protected devices are mounted explicitly with `ro`; their protection is never
cleared. See [Disks](disks.md) for response fields and UI states.

## Privileged Disk Utility and exclusive maintenance (2026-11-29)

Extend the existing official Disk app and typed host bridge with an explicitly approved elevated
capability, rather than granting the app device access. Root-owned, expiring user/session plans
and native target entry precede any mutation; the root agent revalidates the entire physical
family immediately before execution. Storage's old mount controls share the writer lock and
current system/Docker protection checks. Keep external mounts informational and ambiguous UUIDs
unmountable. Physical-provider discovery must handle LVM/RAID branches and Btrfs anonymous mounts;
unknown essential storage disables changes.

Filesystem tools often reopen a device with their own exclusive claim, so holding an O_EXCL file
descriptor alone is incompatible with their safety checks. Use a generated private device-mapper
linear alias to claim the underlying device while retaining each tool's checks. Journal ownership
before creating it, defer kernel cleanup, validate exact UUID on recovery and never remove foreign
holders. Use sfdisk without alias kernel rereads, then reread the physical device after cleanup;
GNU parted's automatic child mappings were incompatible with that ownership boundary.

Only positive native capability probes enable operations. Keep resize to safe offline EXT4 and
clean NTFS, repair to conservative supported engines, benchmarks read-only, and secure erase to
single-namespace NVMe block sanitize with persistent recovery quarantine. Never clear RO, force
unsafe repair, invent progress, or resume a partially destructive job after restart. See
[Disk Utility](disk-utility.md) for limits, evidence and unmeasured hardware qualification.

## SDK distribution alignment and immutable compatibility builds (2026-11-29)

The standalone SDK is a lockstep distribution: all five archives, template artifact URLs and
bridge/host metadata use the same SDK version. Check this before emitting declarations or
archives, and test the actual workspace manifests so a partial version bump fails immediately.

SDK module-graph changes can alter esbuild's minified symbol assignments in every official app
even when a particular app's behavior is unchanged. Compare candidate hashes with the signed
published index before release. Give changed rebuilds patch versions instead of overwriting
published versions or relaxing the immutable-artifact guard. Disk Utility 1.1.0 explicitly requires
EveryOS 0.1.57 because its privileged-agent operations need the new host implementation.

## Confirmed external disk preparation and stable app sessions (2026-11-29)

Storage keeps external mounts informational. Disk Utility's elevated, native-confirmed workflow
may now normally unmount explicitly reviewed external volumes before formatting or mounting them
writable. Bind/subvolume, nested and overmounted paths fail closed. Match complete host mount
records inside a bounded PID 1 transient service, keep the existing storage writer lock, recheck
family identity/protection after preparation, and acquire the existing exclusive alias before
formatting. Never force/lazily unmount, clear device RO or edit external fstab/services.

A writable mount uses the existing UUID manager and linked Linux account at the EveryOS mount
root. Its path change is explicit; existing Unix ownership and filesystem health checks stay in
force. Verify the resulting host mount mode before reporting writable success. Temporary mount
changes can remain after a later failure; report these instead of attempting implicit rollback.

Catalog refreshes replace installation objects even when runtime bytes are unchanged. Bind iframe
lifetime to app ID, version, runtime URL, entry and actual permission grants, and read fresh descriptive metadata through a
ref. Refreshing catalog metadata must preserve the existing document, bridge and user drafts.

## Independent beta channel and diagnostics preferences (2026-12-10)

The public beta feed is offered to every installation whose administrator enables beta. Each
installation explicitly chooses whether to install each beta. The reporting preference controls
automatic delivery independently of the update channel and deliberate feedback submissions.
The diagnostics.everyos.net collector starts in counter mode. The public contact address is
privacy@everyos.net. See [beta and diagnostics](beta-and-diagnostics.md) for the rollout and
release checks.

## Installed software with last use and plan-bound removal (2026-12-10)

Add an **Installed software** tab to the update manager instead of a separate app or a root
terminal: listing, removal and Snap/Flatpak upgrades reuse the update job, its single-job lock,
history, audit and notifications. Cover APT, Snap and Flatpak (system installation) through typed
`software.*` operations; never add a generic command operation.

Last use has no authoritative source on Linux, so combine evidence and show its quality: a
package-level `/proc` observer in the root agent (exe, Snap/Flatpak cgroups, interpreter scripts),
systemd unit activity, and program access times only when they postdate the last change by ten
minutes and the mount records them. Store only package keys and times; show since when observation
runs and how the mount records access times rather than presenting guesses as facts.

Bind removal to a previewed outcome: the plan's digest covers the request, every package removed
and every refusal, and both the API and the root agent re-plan and compare before acting. Keep
protections absolute (essential, base system, EveryOS and its `Depends`, the running kernel, Snap
system snaps, Flatpak runtimes) and consequences as warnings. Do not offer Flatpak data deletion:
a root-run `--delete-data` only reaches root's own copy and would mislead.

## Mobile file launches and package history metadata (2026-12-19)

Mobile file launches go through the foreground app host. A viewer receives the same one-shot
file grant as a desktop window, and returning to Files restores its location from app state.
The built-in text editor handles plain text when the official app cannot receive the file.

Record successful package changes separately from bounded terminal output. History reads local,
size-limited package metadata on demand and renders release notes as plain text for the exact
recorded version. Removal can preserve a small PNG snapshot before the agent revalidates the
confirmed plan. Package detail routes refer to stored job entries and require `system:read`.

## Sandboxed package translations in WebKit (2026-12-19)

In a mobile WebKit test, the editor received its file grant but the browser rejected the first
locale fetch under `connect-src 'self'`. The editor never rendered. Include the exact package
directory as a second source using the validated browser-facing origin and installation key.
Preserve the opaque sandbox, API protections and existing resource permissions. Revalidate the
frame document separately from versioned package assets so existing installations get the fix.

WebKit still rejected a literal IPv6 source in the browser test. Keep the sandbox intact.
On phones the official editor must report readiness. If startup stalls, use only the
host-selected file from a successful grant for the built-in editor. Never treat window state
provided by an app as a file path. Without a granted selection, offer a retry.

## Docker recovery scope (2026-12-21)

Reuse the EveryOS archive and safety-copy workflow for a managed app's private directory.
Group copies by installation ID and restrict the Docker restore form to the selected app.
Keep Docker volume recovery separate because a volume may belong to an external deployment.
The agent streams locally generated archives through Docker's archive endpoints on a
never-started helper. It does not run image code, accept arbitrary paths or stop consumers.
Recovery creates a fresh volume and leaves deployment changes to the owner. A failed
transfer may leave a partial destination because removing a volume by name after a race
could delete data owned by another Docker client.

## Calendar versions (2026-12-29)

EveryOS releases move from `0.1.x` to `YEAR.MONTH.RELEASE`, starting with `2026.12.1-beta.1`.
The third number counts releases within the month, not days. Months have no leading zero because
SemVer forbids it. Betas keep the numbered `-beta.N` suffix: installed updaters since 0.1.61 reject
an unnumbered `-beta` in the signed manifest and would never offer it. The change is one-way, since
updaters only move forward and any later `0.x` or `1.x` version would sort below `2026.12.1`.
App packages and the standalone SDK keep their own SemVer versions because their major number
expresses compatibility.

## Home screen installation (2026-12-29)

EveryOS ships a web app manifest but no service worker. Installation needs none, and an offline
shell would only show stale state for a server that must be reachable anyway. Chromium offers its
install dialog only over HTTPS, so the card falls back to the browser's menu steps over plain HTTP
and on iOS, where a page cannot open that dialog. The iOS status bar keeps its default style: the
translucent one always uses white text, which is unreadable on light themes.

## Backing up Docker volumes in use (2026-12-30)

A volume backup used to require stopped containers. It now pauses the running ones, amending the
[recovery scope](#docker-recovery-scope-2026-12-21) decision. Alternatives considered:

- Copying while containers write mixes files from different moments. A database restored from such
  a copy can be silently corrupt, which is worse than having no backup.
- Stopping and starting gives the cleanest copy, but drops connections, removes `--rm` containers,
  races restart policies and leaves a service down if it fails to start again.
- Filesystem snapshots need LVM, Btrfs or ZFS, which most installations do not have.

Pausing uses the kernel's cgroup freezer: nothing writes, so the copy equals the disk after a power
cut, and processes continue unchanged. The user agrees to a list of names rather than to pausing in
general, so a container that appears later refuses the backup instead of being paused unasked. The
agent records paused containers durably before the first pause because a killed agent would
otherwise leave a service frozen. Compression uses the fastest gzip level for these copies, since
the containers wait for it. Cancelling is a separate agent operation: aborting the request would
report the job as finished before the containers run again.
