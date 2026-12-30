# Docker management

Phase 4 implements Docker Engine management through the agent and an API-backed desktop/mobile
application. The API never accesses the Docker socket. Runtime schemas and the operation registry
validate requests/results; permissions are enforced in both the API and agent.

## Ownership and lifecycle

| Ownership | Source                                    | Behavior                                                                                         |
| --------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------ |
| External  | Discovery without an EveryOS record       | Inspect, logs/stats and explicit container start/stop/restart. No Compose actions before import. |
| Imported  | Owner-authorized Compose import in SQLite | Container controls plus project up/start/stop/restart/update/down with validated host files.     |
| Managed   | Reserved for the Phase 5 installer        | No Phase 4 action creates this ownership. Labels cannot grant it.                                |

The Compose view groups discovered services and hints at CasaOS, Coolify, Runtipi or Portainer
management. Import requires acknowledgment of another manager hint and validates absolute
normalized YAML paths, regular files, size and a services mapping. Importing/removing an import
changes only EveryOS records. Imported projects remain visible after down and can be started with
up from their recorded paths.

Container stop/restart and Compose stop/restart/update/down require UI confirmation. Protected
containers accept only start, including through Compose. Down preserves named volumes/images;
update pulls before recreating and stops if the pull fails. Actions report/audit the real outcome.
There is no automatic prune or deletion of existing containers.

Unused images/networks have explicit deletion controls. Built-in networks and resources referenced
by any container (including stopped ones) cannot be deleted. Volume deletion requires admin-only
`docker:delete` and the exact name typed back; it permanently removes data. Docker performs the
final conflict check, and deletions never use force.

## Backup & Recovery

Open **Docker → Backup & Recovery** and expand a source. The history shows the newest
copy first, including backups for sources that have since been removed. The two lists
have different storage and recovery rules.

- **App data** uses the [EveryOS backup service](backups.md#app-data). Users with
  `backups:manage` can create and verify a standard backup including the selected managed
  directory. Normal database, configuration, wallpaper, home and retention rules apply.
  The app may stop briefly and restart for consistency. Only backups which actually include
  the app's data appear in its row. Administrators can preview and restore that app by
  installation ID with a password and confirmation. This makes a safety backup first and
  leaves settings, personal homes and other apps unchanged. An absent app cannot be restored here.
- **Docker volumes** requires `docker:manage` and `backups:restore` (administrators).
  Eligible volumes use the local driver, local scope and no driver options. Protected
  consumers block capture. Running consumers are paused for the copy after you agree (see
  below). EveryOS checks consumers around the transfer but cannot lock external Docker
  clients. Host bind mounts, images, Compose definitions and volume labels are excluded.
  Volumes can contain sensitive files. Treat the agent's backup disk accordingly.

**Back up** captures a volume. **Verify** checks the compressed size and SHA-256.
**Restore** verifies the copy before requesting a fresh local volume with an unused name.
Choose a new name and enter your password. After success, inspect the copy and update your
deployment to use it. No existing volume is overwritten or reattached. If a transfer fails
after creation, the new volume can be empty or incomplete. Inspect it before use. **Delete
volume backup** also requires password confirmation and affects only the selected archive.

### Volumes in use

If containers are using the volume, the dialog lists them by name and asks for confirmation.
EveryOS then pauses exactly those containers (`docker pause`), reads the volume and lets them
continue before it verifies the archive. They are not stopped or restarted: processes, memory
and open connections survive, and `--rm` containers and restart policies are not affected.
While paused they do not respond, so clients may run into their own timeouts and monitors may
report a short outage. The time depends on the volume size and disk speed. **Cancel backup** ends the copy, resumes the
containers and keeps nothing.

- The copy shows one moment of the volume, as after a power cut. Databases with a
  write-ahead log or journal recover from it on their first start. Data that an application
  only held in memory is not included. For applications without crash recovery, stop the
  container first.
- Each volume is copied separately. Volumes of one deployment that must match each other
  need the containers to be stopped until all copies are done.
- A container that was not listed, or that starts, stops or continues during the copy, fails
  the backup with `in-use`. Containers that restart in a loop cannot be paused, so the volume
  cannot be backed up until they settle. Containers you paused yourself stay paused.
- Before the first pause, the agent writes the container IDs to
  `.volume-backups-host/paused.json` and syncs it to disk. If the agent is killed, its next
  start resumes these containers. If Docker does not answer, it retries every 30 seconds and
  the job fails with `paused`. To resume a container by hand, run `docker unpause <name>`.

The API exposes metadata and job state at `GET /api/docker/backups`. A confirmed
`POST /api/docker/backups` runs one of `create`, `verify`, `restore` or `delete` in the
background. Jobs are serialized, audited and bounded to one hour. Closing the window does
not interrupt the job. Restarting the API clears the in-memory job status. The agent accepts
only volume names, archive IDs and the names of containers to pause through
`docker.backups.list` and `docker.backups.run`. `POST /api/docker/backups/cancel` cancels a
running `create` through `docker.backups.cancel`; other jobs cannot be cancelled. The audit
event of a backup lists the containers it was allowed to pause.

The agent uses Docker archive endpoints through a temporary, never-started container. It
needs a locally available image without declared volumes among the first 64 images. It
never pulls or starts an image. The source mount is read-only, image data copy is disabled
and the agent removes the temporary container by ID without force. A fresh ownership label
guards against Docker returning a pre-existing volume during a name collision.

Archives are local gzip-compressed tar streams under
`<appsRoot>/.volume-backups-host/<id>/` with a JSON manifest, private directories (0700)
and files (0600). They are published by rename after verification. Stopping the agent cancels
a running job and waits for its cleanup. If the agent is killed instead, the next start
deletes the unfinished `.partial-<id>` capture and the never-started helper container. The agent checks for
256 MiB of free space during capture and limits this store to 500 records. There is no
automatic rotation, encryption, download, upload or off-site replication for these copies.
They are separate from the EveryOS backup directory. The development simulator stores
simulated volume metadata separately in `.volume-backups-simulated`. Development with
real Docker disallows volume backup jobs.

## Live data and errors

- Detail exposes environment names, ports, mounts, limits, health and isolation risks. Viewers
  cannot see command/entrypoint; sensitive label names are masked. Logs require `logs:read`.
- One-shot counters are sampled every 5 s while subscribed; the API derives CPU, network and
  block-I/O rates. Missing counters remain null; counter resets do not yield negative rates.
  Docker's host-memory value for an unlimited container is not displayed as a limit.
- History is bounded to 15 minutes and 300 containers, in memory only. Two samples are needed
  before a CPU/rate line exists. History resets on API restart.
- The shared per-tab SSE connection carries metrics and Docker topics. Lifecycle events trigger
  debounced inventory refreshes. Healthcheck exec events are excluded.
- Logs support backlog/follow, demultiplex stdout/stderr, preserve UTF-8 across frames, strip
  terminal control text and bound displayed lines. Stream failures show an error and retry action.
- Development uses labeled simulated Docker if no socket exists or simulation is enabled. With a
  real socket, development is read-only. Production never simulates missing data.

## Verification

Unit/integration tests cover parsing, fake Unix-socket version negotiation/streaming, UTF-8 framing,
file checks, exact Compose arguments/socket binding, cancellation, permissions, strict HTTP input,
container/project protection, ownership, deletion conflicts and audit. Playwright exercises the
built app with a labeled simulator: charts/logs, confirmations, import/down/up, volume name
confirmation and stream error recovery.

Verified on 2026-10-10 on the owner's Raspberry Pi 5 using Node.js 22.23.3, Docker 29.7.2 (API
1.55), Compose 5.4.0 and 11 running containers. A fresh temporary development agent/API pair ran
unprivileged on a separate loopback port. All seven Docker inventory/status/stats endpoints and
container detail/logs returned 200 with host data; read latencies were 16–122 ms in this single run.
The development mutation guard returned 403 for a nonexistent container, and the API returned 409
for an external project's Compose action. No real Docker resource was changed or imported.

| Measurement                                      | Agent    | API       |
| ------------------------------------------------ | -------- | --------- |
| Idle RSS after 15 s                              | 86.2 MiB | 102.3 MiB |
| Idle CPU, one core                               | 0.3%     | 0.1%      |
| Live RSS after 20 s, Docker + metrics subscribed | 92.0 MiB | 89.4 MiB  |
| Live CPU, one core                               | 1.2%     | 0.9%      |
| Peak RSS during this run, including setup        | 96.0 MiB | 160.8 MiB |

The 20-second live interval produced 5 Docker snapshots and 10 host metrics snapshots, with CPU
rates for all 11 containers. None had a configured memory limit; all were correctly shown without
a limit. These are short local measurements with Node.js 22, not production/Node.js 26 benchmarks.
Only the verifier's own processes and newly created temporary state were removed afterward.

Production root-agent operation, real lifecycle/deletion/Compose mutations, root-only file access
and disposable-host rollback still require dedicated acceptance; they were not tested on the
owner's live containers. App Store installation/managed ownership is Phase 5. Root service
packaging/hardening is Phase 8.
