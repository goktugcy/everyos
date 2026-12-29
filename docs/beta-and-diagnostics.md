# Beta channel and opt-in diagnostics (design)

The collector is deployed in counter mode. The 0.1.61 stable release introduces the beta channel.
Production clients disable automatic diagnostics and written feedback pending review of the notice.
This document covers opt-in diagnostics, the collector, the independent beta update channel, and
an estimate of active installations from existing update checks.

## Decisions

| Topic                | Decision                                                                                |
| -------------------- | --------------------------------------------------------------------------------------- |
| Beta and diagnostics | The beta channel and automatic reports are independent choices.                         |
| Consent scope        | One choice per installation, made by an administrator; other accounts see it read-only. |
| Collector            | A Cloudflare Worker with D1, operated by the project, like the community registry.      |
| Manual feedback      | A separate action with an exact preview.                                                |
| Usage statistics     | None. The number of active installations is estimated from existing update checks only. |
| Retention            | 90 days.                                                                                |
| Notice               | The notice names the controller and gives privacy@everyos.net as the contact address.   |

## Goals and non-goals

- Learn about failures in released and beta versions: which component, which operation, which
  stable error code, how often, on which version and channel.
- Let administrators who want it install beta versions early, from the same update screen and
  with the same signed, backed-up, recoverable workflow as stable versions.
- Automatic reports omit user content, direct identifiers and host identity. Free text is sent
  after the author reviews it. Older versions keep their stable feed.
- Not a usage-analytics system: no feature usage, page views, installed apps or installed
  software lists.

## What is sent and what is never sent

| Sent (with consent only)                                                               | Never sent                                                   |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| EveryOS version and channel, CPU architecture, distribution ID and major version       | User names, email addresses, display names                   |
| Component (`api`, `agent`, `web`, `updater`), operation name, stable error code        | File names, paths, file contents, home folder data           |
| Stack positions inside EveryOS's own bundles                                           | Error message text, command output (APT, dpkg, Docker…)      |
| EveryOS update outcome: from/to version, succeeded or rolled back, reason code         | Host name, IP or MAC addresses, network or Tailscale details |
| Occurrence counts, first/last time rounded to the hour                                 | Installed programs or apps, usage statistics, screenshots    |
| A random installation ID (128 bits), resettable, not derived from anything on the host | Kernel build strings, hardware serials, machine IDs          |
| Feedback text the administrator writes, after a preview                                | Anything from accounts' files, chats, notes or settings      |

Error messages and user-supplied paths are excluded. The collector groups failures by stable codes
and captured positions in the shipped bundles. Unknown API exceptions use the static
`INTERNAL_ERROR` code. Private source-map ingestion and source resolution are follow-up work.

The connection itself reveals the sender's IP address to Cloudflare. The collector does not
store it, does not log it and does not derive a location from it (Workers logs are disabled for
this service).

## Consent

- **New installations:** the setup wizard shows the choice as one step, unselected.
- **Existing installations:** after updating to the version that introduces it, the first
  administrator who signs in sees a one-time dialog with two equal buttons: **Join** and
  **Don't join**. Closing the dialog counts as **Don't join**. It is not shown again.
- **Settings → Privacy** (new): the current choice, who made it and when, the installation ID,
  **Delete submitted data and reset ID**, and the last 20 automatic reports verbatim. Other
  accounts can see the reporting state. The API limits identities and payloads to administrators.
- Turning automatic diagnostics off clears their queue and stops future reports. The beta and
  manual feedback choices are independent. A separate deletion action clears already received
  reports and feedback. Preserve opt-outs and deletions when a local backup is restored.
- Each change is audited (`diagnostics.consent`) with the administrator and the new state.

Draft consent text (Turkish is the source language; final wording goes through i18n):

> **EveryOS'u geliştirmeye yardım edin**
>
> İzin verirseniz bu sunucu, EveryOS hatalarıyla ilgili sınırlı teknik bilgileri EveryOS'a gönderir.
> Bu bilgiler hataları incelemek için kullanılır. Beta kanalını ayrıca seçebilirsiniz.
>
> **Gönderilenler:** EveryOS sürümü ve kanalı, işlemci mimarisi, Linux dağıtımı, hata kodları ve
> hatanın EveryOS kodundaki yeri, güncelleme sonuçları ve rastgele bir kurulum kimliği.
>
> **Gönderilmeyenler:** kullanıcı adları, e-posta adresleri, dosya adları ve içerikleri, komut
> çıktıları, sunucu adı, kurulu programlar. Cloudflare bağlantı sırasında IP adresini işler. EveryOS IP adresini rapor veritabanına yazmaz.
>
> Canlı veritabanında 90 günü aşan kayıtlar her gün silinir. Silinen kayıtlar Cloudflare
> yedeklerinde bir süre daha bulunabilir. Tercihinizi Ayarlar → Gizlilik'ten değiştirebilir,
> silme isteği gönderebilirsiniz.
> İletişim: privacy@everyos.net
>
> [Gönderilecek örnek raporu göster] — **Katıl** · **Katılma**

> **Help improve EveryOS**
>
> If you opt in, this server sends limited technical information about EveryOS errors to EveryOS for
> investigation. The beta channel is a separate choice.
>
> **Sent:** EveryOS version and channel, CPU architecture, Linux distribution, error codes and
> where in EveryOS's code they occurred, update outcomes and a random installation ID.
>
> **Not sent:** user names, email addresses, file names or contents, command output, the server's
> name, installed programs. Cloudflare processes the IP address on connection. EveryOS keeps it
> out of the report database.
>
> Records older than 90 days are deleted from the live database each day. Deleted records can
> remain in Cloudflare backups for a limited time. You can change your choice or request deletion
> in Settings → Privacy.
> Contact: privacy@everyos.net
>
> [Show an example report] — **Join** · **Don't join**

Before accepting reports, review the controller identity, purposes, legal bases, Cloudflare
processing and transfers, backup retention, and notices for browser-derived events. The
installation identifier is pseudonymous. Free text may contain personal information.

## Report pipeline in EveryOS

- **Sources:** failed API requests and jobs with their error codes, agent operation failures,
  update worker outcomes, and uncaught browser errors (`window.onerror`, unhandled rejections and
  React error boundaries), which the web client posts to the API only while diagnostics are on.
- **Queue:** the API stores events in its database aggregated by
  `(version, component, operation, code, stack positions)` with a count and hour-rounded
  first/last times. At most 500 distinct rows are kept, plus one immutable batch for retries.
  Unsent data expires after 7 days. The queue and preference use a separate SQLite file at
  `diagnostics/state.sqlite` in the API data directory so restoring the application database
  preserves consent changes and does not replay old reports.
- **Sending:** the unprivileged API sends a batch over HTTPS every six hours (and after an EveryOS
  update finishes), with size and time limits. Failures retry later and never affect the
  operation that failed. Nothing is sent while diagnostics are off.
- **Scrubbing:** a single allow-list serializer builds every payload. Tests feed it errors whose
  messages contain paths, user names, IPs and tokens and assert none of them appears.
- **Feedback form:** text up to 4,000 characters, a category (problem or suggestion) and an
  optional "include recent error codes" box, with a preview of the exact payload. There is no
  contact field; the form says not to include personal information. GitHub Issues remains the
  place for conversations.

Report format (version 1). Each submission carries a stable UUID for retries:

```json
{
  "schema": 1,
  "installation": "VsX2MItQJFFKyISsEX7d-Q",
  "id": "c4bbd732-9ca8-4b1b-bf58-014c104b1e95",
  "version": "0.1.62-beta.1",
  "channel": "beta",
  "arch": "arm64",
  "os": { "id": "debian", "major": 12 },
  "events": [
    {
      "kind": "error",
      "component": "agent",
      "operation": "software.apply",
      "code": "SOFTWARE_PLAN_CHANGED",
      "frames": ["agent.mjs:48120:15"],
      "count": 3,
      "first": 1765364400000,
      "last": 1765375200000
    },
    {
      "kind": "update",
      "attempt": "725bd422-b2db-4591-a857-667fd16328a6",
      "from": "0.1.61",
      "to": "0.1.62-beta.1",
      "outcome": "rolled-back",
      "code": "SERVICE_HEALTH_FAILED"
    }
  ]
}
```

## Collector (`services/diagnostics`)

A Cloudflare Worker with its own D1 database, separate from the community registry, on a
subdomain `diagnostics.everyos.net`.

| Endpoint            | Purpose                                                                  |
| ------------------- | ------------------------------------------------------------------------ |
| `POST /v1/reports`  | A report batch; strict schema, size limit, per-installation daily quota. |
| `POST /v1/feedback` | One feedback message; strict schema, length limit, quota.                |
| `POST /v1/forget`   | Deletes the reports and feedback for an authenticated installation.      |
| `/admin/*`          | Dashboard for the maintainer, behind Cloudflare Access.                  |

- The installation sends a 128-bit random identifier and a separate 256-bit bearer credential.
  Both are held server-side on the installation. The collector stores a scoped HMAC and
  excludes the raw credentials from payload storage. A 90-day deletion marker rejects late retries.
- Workers logs and traces are disabled. The Cloudflare rate limit binding receives a separate HMAC
  of the connection address. Per-installation daily quotas are checked atomically in D1.
- The daily cleanup removes records after the 90-day window. D1 Time Travel can retain prior states
  for 7 or 30 days. Before restoring access to a recovered database, reapply recorded deletions.
- Reports are untrusted. The dashboard escapes feedback and counts results among reporting
  installations. Update outcomes are saved outside the restored SQLite snapshot, then sent by the
  unprivileged API only when automatic reports are on.

## Active installations without consent

Every installation with automatic update checks downloads the signed `release.json` from GitHub
every five minutes (`release-monitor.ts`), and GitHub publishes a download counter per release
asset. Counted over the latest release, `downloads per hour ÷ 12` approximates the number of
installations running at that time. On 2026-12-10 the four most recent releases gave consistent
values of about 40–43.

The collector's cron reads that public counter through the GitHub API every hour and stores the
difference, giving a daily history. Nothing is added to the client and nothing new is collected:
the checks already happen and GitHub already counts them.

Limits: it is an estimate. Restarts and failed checks (retried after 15 minutes) add requests;
offline installations, firewalled hosts and old versions that do not check automatically are
missed; the counter restarts with every release. Reported beta outcomes describe only the installations that sent reports.

Rejected: sending an installation ID with update checks, or routing update checks through the
project's own server to count addresses. Either would create new, non-consented processing of
data that identifies a device, and would undermine the promise that update checks reveal nothing.

## Beta channel

### Versions

- Since 2026.12.1, versions are `YEAR.MONTH.RELEASE`: `2026.12.1` is the first release of December
  2026 and `2026.12.2` the next. The month has no leading zero. This is still valid SemVer and sorts
  after every `0.1.x` version.
- Beta versions are `MAJOR.MINOR.PATCH-beta.N`; ordering follows SemVer: `0.1.62-beta.1` <
  `0.1.62-beta.2` < `0.1.62`. Only the `beta.N` form is accepted.
- The Debian `Version` is `MAJOR.MINOR.PATCH~beta.N` so dpkg orders it the same way; the file name
  and `/usr/lib/everyos/VERSION` use the SemVer form. Every place that parses EveryOS's own version
  use SemVer in the manifest, API and app compatibility checks. The updater compares both spellings
  where needed and verifies the exact Debian value before and after the package install. An app requiring EveryOS `0.1.62` does not install
  on `0.1.62-beta.1`.
- Code that reads the installed version from dpkg validates it with `isDebianReleaseVersion`, not
  `RELEASE_VERSION_PATTERN`. Until 2026.12.1-beta.2 the APT manager used the latter, so system
  package updates and dependency installs failed on every beta.

### Feeds and signing

- Stable stays exactly as today: `latest/download/release.json`, the same manifest fields. Older
  versions reject unknown fields, so the stable manifest must not gain a channel field.
- A beta release is a GitHub **pre-release** (`v0.1.62-beta.1`), which GitHub never returns as
  "latest", so stable and older installations never see it. Its signed manifest is also published
  on a rolling pre-release `channel-beta` (`download/channel-beta/release.json`), replaced on each
  beta publication.
- Beta manifests carry `"channel": "beta"` inside the signed payload and a beta version. New
  clients reject a manifest with a channel field or a pre-release version on the stable feed, and
  require both on the beta feed, so a beta manifest cannot be served as stable.
- The same release gate applies: a tag on `main`, CI green, `package.json` matching the tag, the
  same Ed25519 key in the protected `release` environment. Allowing other branches to sign would
  widen who can produce trusted packages.
- Signed metadata expires after 90 days. Publish a new beta to refresh the feed. Use the protected
  **Withdraw the EveryOS beta candidate** workflow to remove the rolling manifest while preserving
  the versioned download for verification and recovery.

### On the installation

- **Updates → EveryOS** and **Settings → About** show a **Receive beta versions** switch, enabled
  for administrators. It is independent of diagnostics. Turning it on requires `system:manage`
  and an unlocked sudo grant. Turning it off still checks `system:manage`.
- The choice is stored root-owned (`/var/lib/everyos-updates/channel.json`) through a typed agent
  operation, so the update worker reads it from a root-controlled place.
- With beta on, the panel shows the stable row as today and a separate beta row when the beta
  feed offers a version newer than both the installed and the stable version, with **Install beta
  version**. Installing is always a separate, explicit action. A new beta raises a
  `release-beta-available` notification, only on installations with beta on. Both enqueueing and
  the worker recheck eligibility and the current signed candidate. Withdrawal or opting out
  prevents a queued beta install from starting.
- A beta installation always moves forward to the highest offered version: when `0.1.62` stable
  is published, `0.1.62-beta.3` is offered `0.1.62`.
- **No downgrade:** a beta can migrate the database forward. Turning beta off keeps the installed
  beta until a stable version newer than it is available. The switch says so before it changes.
- Recovery is unchanged: the worker re-verifies the cached package of the installed version (beta
  or stable) before stopping anything and restores it with the database snapshot on failure.

### Migrations

A migration in a published beta is immutable. Fixes go into a new migration. Release preflight
compares the Git blob hashes of numbered migrations against each published stable and beta tag
since the 0.1.60 baseline.

## Threats considered

| Threat                                        | Mitigation                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Personal data leaking through error text      | Allow-list serializer, no message text, scrubbing tests, verbatim payload view in Settings. |
| Device tracking across reports                | Random resettable ID, HMAC at rest, no IPs, 90-day retention, deletion endpoint.            |
| A compromised API enabling beta               | Channel stored root-owned via a sudo-gated agent operation; packages are still signed.      |
| Serving a beta manifest as stable             | Channel inside the signature; stable feed rejects channel fields and pre-release versions.  |
| Older installations confused by beta releases | GitHub "latest" excludes pre-releases; stable manifest format unchanged.                    |
| Spam or forged reports                        | Schema and size limits, rate limiting, quotas, blockable IDs; reports never drive security. |
| A beta that cannot go back                    | Explicit warning, forward-only path to the next stable, frozen published migrations.        |

## Rollout

1. **Collector:** `services/diagnostics` Worker, D1 schema, dashboard, retention and the GitHub
   counter cron. Independent of any EveryOS release; the active-installation history starts here.
2. **EveryOS 0.1.61 (stable):** beta-version parsing, the beta switch, release workflow support
   for beta tags, and the migration freeze check. The consent flow, report sender and feedback
   form remain available for development and testing. Production installs show the disabled state
   in Settings → Privacy without a consent prompt.
3. **0.1.62-beta.1:** the first beta, carrying the Installed software feature.
4. **0.1.62 (stable):** after beta feedback.

## Before the first production release

1. Deploy the collector in counter mode and verify the owner-only dashboard.
2. Verify that production installs skip consent and disable diagnostics collection, feedback and
   submissions. Complete privacy review and verify the privacy mailbox, deletion and restore
   before enabling these features in a subsequent release and opening intake.
3. Implement the independent preferences, diagnostics sender and verified beta updater.
   Keep Installed Software out of the infrastructure release. Diagnostics uses a separate local
   database, so the first beta can introduce Installed Software's existing migration number.
4. Verify signed stable to beta to stable updates, rollback, withdrawal and older stable clients on
   ARM64 and AMD64. Verify that publishing a beta leaves the stable release and catalog unaffected.
5. Review CI and the public website update brief before merging and creating a release tag.

## Collector deployment and verification

Run the local checks from the workspace root.

```sh
pnpm --filter @everyos/diagnostics typecheck
pnpm --filter @everyos/diagnostics test
pnpm --filter @everyos/diagnostics build
```

To verify the scheduled code against GitHub in the local Worker runtime, apply migrations with
`--local`, run `wrangler dev --local --test-scheduled`, and invoke the `15 * * * *` trigger in
Local Explorer. Confirm `outcome: ok` and a row in `release_download_samples`.

Use the dedicated D1 database named `everyos-diagnostics`, with the EU jurisdiction selected at
creation. The counter Worker is independent of the community registry and the application release.
Cloudflare Access protects `diagnostics.everyos.net/admin` with a policy that allows the project's
operator alone. The Worker also verifies the Access token's issuer, application audience and
operator identity. The local configuration disables both public development and preview URLs.

Generate the ignored production configuration with the database ID and the Access settings.

```sh
pnpm --filter @everyos/diagnostics configure \
  --database-id <diagnostics-database-id> \
  --access-team-domain <team>.cloudflareaccess.com \
  --access-audience <diagnostics-application-aud> \
  --access-operator-email <operator-email>
pnpm --filter @everyos/diagnostics exec wrangler d1 migrations apply everyos-diagnostics \
  --remote --config wrangler.production.jsonc
pnpm --filter @everyos/diagnostics exec wrangler deploy --config wrangler.production.jsonc
```

Use `configure --replace` when regenerating the local production configuration. If a first deploy
uploads a Worker version but fails while attaching triggers, confirm the active version with
`wrangler deployments list` and apply routes and schedules with
`wrangler triggers deploy --config wrangler.production.jsonc`. The GitHub sample runs at minute 15
of each UTC hour. Retention runs daily at 03:29 UTC. Two consecutive readings of the same asset
are needed before the chart can show its first estimate.

The Worker can read the public API without credentials in local development. If GitHub denies
unauthenticated requests from the deployed Worker, create a fine-grained GitHub token scoped to
`goktugcy/everyos` with read-only Contents access. Save it as the Cloudflare Worker secret
`GITHUB_READ_TOKEN` and verify subsequent samples in D1. This secret is independent of report
intake. A failed sample leaves a gap in the chart.

Start in `counter` mode. Check `GET /health` returns 200 with intake disabled, unauthenticated
requests to `/admin/` require Access, and the three intake routes return 503. Verify the protected
panel with the operator session. Seed no estimates. After privacy review and verified client
integration, generate the configuration in `full` mode and pass the persistent, randomly generated
installation HMAC key through Wrangler secrets. Hold the key securely across redeployments. Use
`delete-only` during an intake pause after real data has been received. Before any D1 restore,
pause intake and panel access, preserve the deletion markers from the current database, and
reapply those markers and the associated deletes before serving the recovered database.

## Website update brief

> Prepare the EveryOS 0.1.61 update on everyos.net using the released GitHub tag and reviewed
> release notes as the source of truth. Keep the existing stable installation URL and the site's
> navigation and locale structure. Update the stable version references on each localized home
> page, the changelog (`/<locale>/changelog/`) and the Updates guide (`/<locale>/docs/updates/`)
> across the site's ten locales. Describe where an administrator can enable the beta channel,
> the sudo check, the separate beta row and its explicit install action. Explain that beta
> participation and automatic error reporting are independent, and how an installed beta moves
> to the next stable version after the administrator disables the beta channel.
>
> Publish the prepared beta documentation after 0.1.61 is the signed stable release. Describe
> automatic error reporting and written feedback as disabled in production. Describe
> active-installation numbers as estimates from existing update checks. List a beta separately
> from stable downloads only once its signed pre-release is available.
>
> For the later diagnostics rollout, add the reviewed privacy notice and link to it from the
> localized documentation and footer. Include `privacy@everyos.net`, the exact automatic-report
> fields, the manual feedback flow, retention, Cloudflare processing, and how administrators can
> disable reporting or request deletion.
