# Update manager (Phase 7)

## EveryOS beta channel

Administrators can enable **Receive beta versions** in Updates → EveryOS or Settings → About
after unlocking Linux sudo. The channel is available independently of automatic diagnostics.
A beta appears beside the stable release and requires an explicit install. Disabling the switch
removes beta offers and prevents queued beta jobs from starting. The next newer stable release
can update an installed beta. The updater verifies signed package metadata and retains its normal
backup and recovery steps. See [beta and diagnostics](beta-and-diagnostics.md) for the rollout.

## EveryOS version updates (Phase 8)

The production API checks the signed release feed automatically every five minutes, starting
about 20 seconds after service startup, so a published release is announced within about six
minutes. It inspects cached status each minute and retries a failed remote check after 15
minutes, preserving verified cached data. Each remote check downloads only the small signed
`release.json`. No browser or signed-in user is
needed for discovery. Each new compatible version creates one durable update notification;
repeated checks preserve read/dismiss state. Popup preferences are honored. Its action opens
Settings → About, which also displays the real last-check time and automatic-check cadence.
Discovery never installs an update.

GitHub release descriptions and the update panel's signed notes are separate. To correct wording
for the current release, review and merge `docs/release-notes.md`. Create a
`v-notes-<version>-<sequence>` maintenance tag on the merged, CI-qualified source commit, then
dispatch **Amend signed release notes** on that tag with the version. The tag must be on `main`,
match its current file tree and have successful CI. Maintenance tags do not publish a new
EveryOS version. This preserves the signing environment's existing tag-only policy.
The protected release environment verifies the
existing signature and signs only the amended notes with the same key. Package identities,
compatibility, publication time and expiry remain unchanged. The workflow backs up the original
metadata, verifies the published amendment and restores the original if publication fails.
Existing installations receive the correction on their next update check; administrators can
also use **Check for updates** in Settings → About. This does not install a package.

Settings → About and Updates → EveryOS share the same version-update panel, showing the real
installed/available version, signed release notes and supervised job progress. Administrators
can check and install directly from either screen without entering the EveryOS password again.
An authenticated, unlocked administrator session and explicit update confirmation are required;
linked Linux privileges are checked independently. Older clients may send an optional legacy
`password` field, but installation neither requires nor verifies it.
The same administrator-approved workflow
is available through `everyos update`.
It verifies the publisher signature, package hash/architecture/upgrade path and a fresh safety
backup of the database and all account homes. A separate systemd worker survives API/agent
restarts and recovers the prior package **and database** after a failed upgrade. Root-owned release
trust configuration and a verified previous package are required; development mode cannot install
host packages. See [packaging.md](packaging.md) for installation, release signing and recovery.

The signed-in desktop watches update status even while both update panels are closed. Once the
worker reports a finished, successful job and the API reports that job's target version, a tab
running an older bundle flushes pending preferences and reloads once. A session-storage receipt
prevents the retained completed job from causing a reload loop; a current bundle never reloads.
Polling and visibility recovery cover missed events during API restarts. Failed, unfinished and
rolled-back jobs do not trigger this refresh.

The shared release stream retains its latest status for windows opened later in the same unlocked
session with `system:read`. Locking, signing out, changing sessions or losing that permission clears
the snapshot. Recovery reads run one at a time with a bounded timeout; a newer stream status
invalidates an older HTTP response without aborting a healthy request.

The default release source is `https://github.com/goktugcy/everyos/releases`. The verified
installer records this source and the independently supplied publisher public key in root-owned
`/etc/everyos/release.json`. The one-command `install.sh` bootstrap embeds the same public key;
its initial trust comes from HTTPS to the official GitHub release, with an independently verified
manual alternative documented in [packaging.md](packaging.md). Checks read
`latest/download/release.json`; installation downloads
`download/v<VERSION>/everyos_<VERSION>_<ARCH>.deb` and verifies its signed identity and hash.
The browser cannot change the source or trust key. A production signing secret and a published
signed release are required before this default source can supply a live update.

The first signed public release is
[v0.1.0](https://github.com/goktugcy/everyos/releases/tag/v0.1.0). The published metadata, both Linux
packages, public key and installer were downloaded without GitHub authentication and verified
using the actual update transport. See [the publication record](phase8-acceptance.json) for the
publisher fingerprint, source commit and package hashes.

The same release now includes the self-contained `install.sh` bootstrap and its detached
signature. The public one-command installation was verified on a fresh disposable Debian 12
ARM64 host; its record is `verification.oneCommandBootstrap` in the acceptance file. These assets
were added from a follow-up commit without replacing the original tag, packages or signed manifest.

After the owner's repository rename, the updater and bootstrap installer recognize the old
`https://github.com/goktugcy/otuken/releases` root as the new EveryOS source. Existing installations
use the new URL on configuration reads, without rewriting their root-owned file or replacing the
publisher public key. Other explicitly configured sources remain unchanged. The release workflow
publishes to its own `GITHUB_REPOSITORY`, rather than inferring an old Git remote. The repository
is public, so clients do not require a GitHub token; public visibility alone does not publish a
signed release.

## Operating-system package updates

### Package-service filesystem safety

The privileged agent and release worker run APT/dpkg maintainer scripts, which can rebuild an
initramfs even when the selected package is not a kernel. Their units must use
`ProtectKernelModules=no`: systemd's `yes` setting hides `/usr/lib/modules`, in addition to
blocking module-load syscalls. The unprivileged HTTP API keeps its existing strict sandbox,
including `ProtectKernelModules=yes`. The update worker also permits `AF_NETLINK` for package
hooks that query udev/network state. Other unit protections remain in place.

Before an APT refresh/install/upgrade or a release install/rollback, the executor checks its actual
filesystem view against PID 1's root: module trees, the running kernel's module metadata, `/boot`
and the dpkg database must be visible and refer to the same host objects. Relevant mounts must
be writable. This checks the running namespace, so merely editing a unit file and reloading
systemd cannot trick an already restricted process into proceeding. Missing/unreadable metadata,
a hidden tree, a read-only boot/module/database mount or an unverifiable host view fails closed.
Minimal containers without the host's kernel module tree are intentionally refused for host
package mutations. Read-only package queries remain available. Explicit APT list refreshes also
use the filesystem gate because APT can run administrator-configured post-invoke hooks.

APT and normal EveryOS installs audit dpkg state before mutation and after an otherwise successful
installation; release recovery also requires a clean audit before clearing its transaction.
Unfinished package configuration is not reported as success or silently repaired by
installing another package. A release recovery transaction is retained if its environment is unsafe;
a new request cannot overwrite that transaction. Recovery can resume after an administrator fixes
the environment. These checks are not proof that an initramfs is bootable and do not regenerate or
repair existing boot images automatically.

#### Existing installations affected by the old unit policy

Versions whose package services have `ProtectKernelModules=yes` remain affected until their
running service namespaces are replaced. Do not use a potentially restricted EveryOS worker to
repair a damaged kernel installation. A privileged host administrator should first pause scheduled
updates and ensure no APT/dpkg/initramfs operation or EveryOS release transaction is running;
never kill such a transaction or restart its agent midway through it.

From an ordinary host SSH/physical terminal outside EveryOS, create administrator-owned service drop-ins setting
`ProtectKernelModules=no` for **both** `everyos-agent.service` and `everyos-update.service`, and
include `AF_NETLINK` in the worker's address-family allowlist. Run `systemctl daemon-reload`, then
restart the idle agent. The idle oneshot worker will get the corrected namespace on its next start.
Do not relax the API unit. `systemctl show` describes the loaded policy, not necessarily the
namespace of a process started before the change; a safe executor restart is necessary.

An unbootable host needs recovery outside EveryOS, with its actual root/boot/encryption layout
identified by an administrator. A successful EveryOS code update alone cannot certify or repair
images previously generated with missing modules. Preserve any known-good boot image before
manual repair and verify the host's package and boot state before restarting.

The **Package environment safety** CI jobs demonstrate the old/new module visibility
using real systemd namespaces on fresh AMD64/ARM64 hosted VMs. The preflight fixture suite runs
in a separate read-only root with no network/credentials, a capped scratch tmpfs, and explicit
CPU/memory/process/file-size/runtime limits. It does not install a kernel or modify real `/boot`.

Reference: [systemd v255 execution environment documentation](https://github.com/systemd/systemd/blob/v255/man/systemd.exec.xml).

The **Updates** app (`everyos.updates`) lists upgradable APT packages, explains each one and runs
package-list refreshes and upgrades as background jobs. Nothing ever starts on its own: EveryOS
never upgrades the operating system automatically. Scheduling a refresh or a security upgrade is
an explicit choice in the scheduler ([tasks.md](tasks.md)).

## What it shows

- Upgradable packages from `apt list --upgradable` (via the agent's cached collector), with the
  installed and candidate versions, the suites they come from, and whether the update comes
  from a security suite.
- Package details from `apt-cache policy` and `apt-cache show`: section, installed size,
  description, homepage, maintainer and origins.
- Job history (the last 50 jobs) with the end of apt's output (64 KiB), the user, the outcome and
  the number of upgraded packages.

## Jobs

| Action  | Command                                                       |
| ------- | ------------------------------------------------------------- |
| Refresh | `apt-get update`                                              |
| Upgrade | `apt-get -y --no-remove … install --only-upgrade -- <names…>` |

The all-packages action resolves the current upgradable package list and excludes EveryOS. An
explicit APT request for EveryOS is refused: self-updates use the signed release workflow above.

Upgrades are unattended and conservative:

- `--no-remove`: an upgrade that would remove a package fails instead.
- `--force-confdef --force-confold`: locally modified configuration files are kept.
- `DEBIAN_FRONTEND=noninteractive`, `NEEDRESTART_MODE=l` (needrestart only lists services) and
  `APT_LISTCHANGES_FRONTEND=none`.
- `install --only-upgrade` never installs a package that is not installed yet. Package names are
  validated (`^[a-z0-9][a-z0-9+.-]{0,127}$`) and passed after `--`.

One job runs at a time; another request answers `409`. A job runs in the background,
independently of the HTTP request; its output streams over SSE (`/api/updates/jobs/:id/events`)
and its result is stored, audited (`updates.refresh`, `updates.upgrade`) and announced in the
notification center (`updates-installed`, `updates-failed`). A busy dpkg lock is reported as
`busy`. A job interrupted by an API restart is marked `interrupted`; its real outcome on the host
is unknown and the package list shows the current state.

The UI releases its action buttons on every terminal job outcome, including failures. It tracks
the job independently of the selected tab and polls the persisted status while it is running,
so a lost SSE connection cannot leave the screen locked. Starting a request also locks the
actions until the request settles, preventing duplicate submissions. In Packages and Installed
software, a new job opens the output panel automatically. After completion you can collapse the
output and reopen it from the job's status row.

Preflight failures are retained in the job's error field and bounded output, even when APT
never started. Both the live log and history show the localized reason. A missing Linux mapping
or sudo authorization is distinguished from an APT error or agent connection failure.

### Package history

**History** shows one row per job with its outcome, source, user and time. Narrow windows group
the source and user below the outcome. Select a row to expand installed, updated and removed
packages with available version details. A separate disclosure shows the raw output. APT learns the package changes from its
unpack and configure output, including when every pending package was selected. Snap and Flatpak
compare the selected packages' installed versions and revisions. Successful removals record the
confirmed removal plan. Older APT jobs can recover details from the retained output, and the
interface identifies incomplete details and lists requested packages when available.

Package rows use a local PNG when available, with bounded icon snapshots for removals. Open an
updated package to read release notes for its recorded version. The agent reads APT changelogs and
installed Snap or Flatpak AppStream metadata when available. Notes depend on the publisher and the
metadata still present on the host. [Debian documentation policy](https://www.debian.org/doc/debian-policy/ch-docs.html#changelog-files-and-release-notes),
[Flatpak command reference](https://docs.flatpak.org/en/latest/flatpak-command-reference.html).

## Permissions and modes

- Viewing needs `system:read`; refreshing and upgrading need `system:manage` (administrators). The
  agent re-checks the permission.
- Production mutations also require a linked Linux account with actual sudo rights. Linux sudo
  verification uses the selected duration, including indefinite account-wide grants; legacy
  requests without a duration retain five-minute session grants. Linking alone does not grant
  sudo. A failed job offers **Verify sudo access** in the Updates app, using the same credential
  flow as Settings → Account. After authorization, the administrator explicitly retries the
  refresh or upgrade. Passwords are never stored or included in update logs.
- A development agent never changes host packages: `apt.refresh` and `apt.upgrade` are denied by
  its policy unless the clearly labelled development simulator answers them (used by the
  browser tests).

## API

| Method | Path                                          | Permission      | Notes                                                                                                             |
| ------ | --------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/updates`                                | `system:read`   | `{ updates, running }`                                                                                            |
| `GET`  | `/api/updates/packages/:name`                 | `system:read`   | Package details                                                                                                   |
| `GET`  | `/api/updates/jobs`                           | `system:read`   | History                                                                                                           |
| `GET`  | `/api/updates/jobs/:id`                       | `system:read`   |                                                                                                                   |
| `GET`  | `/api/updates/jobs/:id/events`                | `system:read`   | SSE: `line` events, then `done`                                                                                   |
| `GET`  | `/api/updates/jobs/:id/packages/:index/:kind` | `system:read`   | `notes` returns `{ notes }`. `icon` returns PNG or `204`. The index refers to a recorded package change.          |
| `POST` | `/api/updates/refresh`                        | `system:manage` | `{}` → `202` job                                                                                                  |
| `POST` | `/api/updates/upgrade`                        | `system:manage` | `{ all: true, confirm: true }` or `{ packages, confirm: true }` → `202` job                                       |
| `GET`  | `/api/updates/software`                       | `system:read`   | `?scope=apps\|all` (default `apps`): installed software with last use                                             |
| `POST` | `/api/updates/software/plan`                  | `system:manage` | `{ kind: "remove", manager, ids, purge }` or `{ kind: "autoremove", manager: "apt", purge }` → plan with `digest` |
| `POST` | `/api/updates/software/remove`                | `system:manage` | `{ request, digest, confirm: true }` → `202` job; `409` when the plan changed or is blocked                       |
| `POST` | `/api/updates/software/upgrade`               | `system:manage` | `{ manager: "snap"\|"flatpak", ids, confirm: true }` → `202` job                                                  |

## Installed software

The **Installed software** tab lists what is installed through APT, Snap and Flatpak, when each
program was last used, and provides administrator actions for removal and upgrade. It answers through the
agent (`software.*` operations); there is no generic command operation.

Click a program row or use its **Program details** button to see its package identity, version,
size and usage. Right-click the row for **Info**, **Update** when a newer version is available,
and **Remove**. Update and removal respect package permissions and require confirmation. An
administrator can select visible removable programs with the checkboxes and
review a separate removal plan for each package manager. Each plan supports up to 20 selected
programs and requires explicit confirmation. Changing the filter clears the selection.

**Generate AI summary** asks a configured assistant to explain what the selected program is usually
used for. `POST /api/ai-agents/:kind/software-explanation` takes
`{ manager, id, scope, locale }`, verifies the package against host inventory and streams the
answer. The request requires `system:read`, `apps:manage` and `terminal:access`. Only the package
identity, manager and simulation flag are forwarded to the assistant. The summary is separate
from chat history and does not run package actions.

### What it lists

| Manager | Source                                                                        | Shown as an application                                                                                          |
| ------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| APT     | `dpkg-query -W` (installed and held packages), `/var/lib/apt/extended_states` | Manually installed, not essential or `required`/`important`, not in the `libs`/`oldlibs`/`metapackages` sections |
| Snap    | snapd's REST API (`GET /v2/snaps` on `/run/snapd.socket`)                     | Every snap except bases, `core`, `snapd`, kernels and gadgets                                                    |
| Flatpak | `flatpak list --system --app` and `--runtime`                                 | Applications; runtimes are listed under **All packages** only                                                    |

**Applications** is the default view; **All packages** adds libraries, automatically installed
packages, runtimes and the base system. Flatpak covers the system installation only: per-user
installations live in each user's home and are not read. At most 5,000 entries are returned
(`truncated` says when more exist), sized to the agent's 1 MiB message limit.

An entry carries its version, installed size, when it was installed or last updated (the dpkg
file list, the snap's install date, the Flatpak deployment), systemd services shipped with it,
a pending update (APT candidate and security flag from the update list; Snap and Flatpak
updates from the last list refresh, see below) and whether it is held. The inventory is cached
for a minute and recomputed at once when dpkg's status changes or after a removal or upgrade.

### Last use

There is no single record of when a program was used, so three kinds of evidence are combined
and the most recent wins (a running program counts as used now):

- **Process observation.** The root agent samples `/proc` every 30 seconds and maps each process
  to its package: `/proc/<pid>/exe` through dpkg's file lists, a `snap.<name>.*` cgroup or a
  `/snap/<name>/` executable, an `app-flatpak-<id>-*.scope` cgroup. For script interpreters
  (Python, Perl, Node, shells…) the script under `/usr`, `/bin`, `/sbin` or `/opt` counts instead.
  Only the package key and the time it was last seen are stored, in
  `/var/lib/everyos-agent/software-usage.json` (0600): no command lines, arguments, users or
  paths. Observation starts with the agent; the tab says since when.
- **Service activity.** For units shipped by a package, `systemctl show` reports whether one is
  active and when it last stopped (converted from the monotonic clock).
- **File access times.** The newest access time of the package's programs (`/usr/bin`,
  `/usr/sbin`, `/usr/libexec`, `/usr/games`…). An access within 10 minutes of the file's last
  change is the installation itself and is ignored. The tab shows how the root filesystem
  records access times, read from `/proc/1/mountinfo`: exactly (`strictatime`), at most once a
  day (`relatime`, the Linux default), or not at all (`noatime`, which leaves observation as the
  only evidence).

Limitations: a command shorter than the sampling interval may be missed by observation;
`relatime` makes file evidence day-precise; tools that read program files (backups, scanners,
`file`) update access times without running anything; a program started through a path dpkg
does not list (a symlink outside the package, a copy) is not attributed. "Not used since
installation" means that access times are recorded and none followed the installation; "not
seen since" names when observation began.

### Removal

Removal is a two-step, confirmed operation:

1. `POST /api/updates/software/plan` simulates the removal and returns every package it would
   remove (`selected`, `dependent` for reverse dependencies, `unused` for clean-up), the space it
   would free, refusals (`blocked`) and warnings, with a SHA-256 `digest` of the outcome. APT
   plans come from `apt-get -s remove|purge|autoremove`.
2. `POST /api/updates/software/remove` carries the request, that digest and `confirm: true`. The
   API plans again and answers `409 CONFLICT` with `details.reason` `SOFTWARE_PLAN_CHANGED` when
   the outcome changed, or `SOFTWARE_REMOVAL_BLOCKED` when something is refused. The root agent
   plans once more immediately before acting and refuses the same way, so exactly the confirmed
   packages are removed or nothing is.

| Manager | Command                                                                                                     |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| APT     | `apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold remove\|purge -- <names>` |
| APT     | `apt-get -y … autoremove [--purge]` (**Clean up unused**)                                                   |
| Snap    | `snap remove [--purge] -- <names>`                                                                          |
| Flatpak | `flatpak uninstall --system -y --noninteractive -- <refs>`                                                  |

At most 20 programs are removed by one request. Purging deletes APT configuration files under
`/etc`, or removes a snap without keeping its automatic snapshot. Flatpak removal always keeps
each user's data in `~/.var/app`: the root agent could only delete its own copy, so the option is
not offered and the API refuses it. APT removals use the same package-environment and
`dpkg --audit` checks as upgrades, never pass `--allow-remove-essential`, and fail when the
removal would install anything.

**Never removed** (the plan is blocked): essential packages, `required` and `important` packages
(the base system), EveryOS and every package its `Depends` field names (`libc6`, `systemd`,
`sudo`, `python3`, `openssl`, `iproute2`, PAM…), the running kernel, Snap bases, `core`, `snapd`,
kernels and gadgets, and Flatpak runtimes. A plan is also blocked when nothing would be removed
or a package is not installed.

**Warnings** (shown before confirmation): remote access (`openssh-server`, Tailscale, WireGuard,
`cloudflared`…), networking (NetworkManager, netplan, DHCP clients, firewalls), containers and
VMs (Docker, containerd, Podman, LXD, MicroK8s), metapackages, kernel packages, and programs that
are running.

### Snap and Flatpak updates

Refreshing the package lists also runs `snap refresh --list` and
`flatpak remote-ls --system --updates`; their results appear as pending updates in the tab and as
lines in the refresh job's log (a failure there does not fail the refresh). A row's upgrade
action runs `snap refresh -- <name>` or `flatpak update --system -y --noninteractive -- <ref>`;
APT rows use the regular upgrade job.

### Jobs, permissions and modes

Removals (`remove`, `autoremove`) and Snap/Flatpak upgrades are update jobs: one job at a time
with APT, live output, history with the manager and purge flag, audit (`updates.remove`,
`updates.autoremove`, `updates.upgrade` with `details.manager`) and notifications
(`software-removed`, `software-remove-failed`). Listing needs `system:read` and runs in the root
agent, which reads world-readable package data and the package-level observations above (no more
than `ps` shows any local user). Plans, removals, upgrades and the Snap/Flatpak update check need
`system:manage`; changes also need a linked Linux account with sudo authorized. A development
agent never changes host software: `software.apply` and `software.check` are denied unless the
labelled simulator answers them (used by the browser tests).

## Restart and shutdown

**Restart required.** The agent reports `power.reboot.status` (cached for 5 s):

- `flag`: Debian/Ubuntu's `/run/reboot-required` exists; `/run/reboot-required.pkgs` names the
  packages that asked for it (validated names, at most 200).
- `kernel`: `/boot` holds a kernel of the running flavour (`-generic`, `-raspi`, `-rpi-v8`…) that is
  newer than the running one, or the running one was removed. Releases compare by their numeric
  parts, so `6.8.0-10` is newer than `6.8.0-9`. `/boot` is used rather than `/lib/modules`, which
  services with `ProtectKernelModules` cannot see. Hosts without kernels in `/boot` report only
  the flag.

The Updates app shows a notice with **Restart now** while a restart is required, and the monitor
raises the `reboot-required` condition (resolved after the restart).

**Restart and shut down** are in the EveryOS menu (and the mobile shell) for `system:manage`. The
dialog asks for the account password, confirms the action by name, and lists running work that a
restart would interrupt: an EveryOS update being installed, a backup or restore, app jobs, an
APT job, and file transfers. An EveryOS update in progress always blocks; the others can be overridden explicitly
(`force`). The agent schedules `systemctl reboot|poweroff` 5 s later through a transient systemd
timer (`everyos-power`), so the API can answer first; a second request while one is pending is a
conflict. Production also requires a linked Linux account with sudo authorized, like upgrades.
The action is audited (`system.power`, with any overridden blockers) and announced to everyone
who can see the system (`power-scheduled`). A development agent only simulates the action.

**Automatic reload.** The waiting screen remembers the `bootMarker` returned when the action was
scheduled. It reloads once the database and agent are ready and the host reports a different
marker, even if the browser was asleep for the whole outage. It also recovers after a powered-off
machine is turned back on. Each check has a five-second timeout. Bringing the tab to the foreground
or reconnecting to the network prompts another check.

The agent derives the marker from the Linux boot ID without returning the raw UUID. If procfs
does not provide it, the marker lasts for the agent process. With older agents that omit the
field, the browser uses an observed outage or the host's reported boot time.

| Method | Path                         | Permission      | Notes                                                                                                              |
| ------ | ---------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET`  | `/api/system/power/reboot`   | `system:read`   | `{ source, required, reasons, packages, kernel, bootMarker? }`                                                     |
| `GET`  | `/api/system/power/blockers` | `system:manage` | `{ blockers }`                                                                                                     |
| `POST` | `/api/system/power`          | `system:manage` | `{ action, confirm, password, force? }` → `202 { source, action, at, bootMarker? }`, `409` with `details.blockers` |

## Limitations

- Firmware updates outside APT (for example the Raspberry Pi EEPROM) are not detected as
  requiring a restart.
- Held packages and phased updates are left to apt's own rules.
- Pending upgrades in the **Packages** tab are APT only (Debian, Ubuntu, Raspberry Pi OS); Snap
  and Flatpak updates are listed and applied per program under **Installed software**.
- Per-user Flatpak installations and software installed outside a package manager (`/usr/local`,
  `/opt` archives, pip, npm) are not listed.
