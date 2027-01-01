EveryOS 2027.1.1-beta.1 fixes automatic reload after a Linux restart.

- After a kernel update, choose Restart now in Updates. The desktop reloads when the server
  is ready, even if your browser tab was in the background throughout the restart.
- If a connection stalls, EveryOS retries automatically. Returning to the tab or reconnecting
  to the network also triggers a check.

EveryOS 2026.12.1 adds Docker data backups, opens from the phone home screen and uses calendar versions.

- Open Docker → Backup & Recovery to back up, verify and restore the data of an app
  installed from the store. Restoring changes only the selected app and makes a safety
  backup first.
- Administrators can also back up Docker volumes while their containers run. EveryOS lists
  the running containers by name and, after you agree, pauses only those while it reads the
  data. They do not respond during the copy, then continue without a restart. You can cancel
  at any time.
- A volume copy shows one moment, as after a power cut. Databases such as PostgreSQL recover
  from that on their own. Stop applications without crash recovery before backing up.
- Each volume copy is verified with SHA-256 and restores into a new volume. Existing volumes
  are never overwritten. Copies stay on this server without automatic retention or an
  off-site copy.
- On a phone, a card on the EveryOS home page shows how to add EveryOS to the home screen.
  It then opens full screen with its own icon. You may need to sign in again there. If you
  added it before this version, remove it and add it again to get the new icon.
- In Updates, job output no longer covers the restart notice on small screens.
- This release includes security fixes in Hono 4.13.26, mysql2 3.25.0 and ws 8.23.4, and
  Whiteboard 1.0.4 in the store. The five standalone SDK packages ship together as version
  1.1.7.
- Versions now use the year, the month and a release number within that month, so 2026.12.1
  follows 0.1.63. Every earlier stable version and all 2026.12.1 betas upgrade through the
  regular stable update. Automatic diagnostics and written feedback remain disabled in
  production.

EveryOS 2026.12.1-beta.4 backs up Docker volumes while their containers are running.

- Docker → Backup & Recovery no longer requires you to stop the containers that use a volume.
  It lists the running ones by name and, after you agree, pauses only those while it reads
  the data. They then continue where they left off, without a restart.
- Paused containers do not respond. How long that takes depends on the volume size and disk
  speed. You can cancel a running backup, and the containers continue at once.
- The copy shows one moment of the volume, as after a power cut. Databases such as PostgreSQL
  recover from that on their own. Stop applications without crash recovery before backing up.
- If the EveryOS agent is interrupted during a copy, it resumes the containers when it starts.
- Volumes used by a container that keeps restarting cannot be backed up until it settles.

EveryOS 2026.12.1-beta.3 fixes Updates on phones and opens from the home screen like an app.

- In Updates, job output no longer covers the restart notice on small screens. The page
  scrolls when its content does not fit, and phones show the output at the top.
- On a phone, a card on the EveryOS home page shows how to add EveryOS to the home screen.
  It then opens full screen with its own icon, without the browser bars. On Android over
  HTTPS, supported browsers can add it with one tap.
- Closing the card hides it on that device. The steps stay in Settings → About, also on tablets.
- You may need to sign in again the first time you open EveryOS from the home screen. If you
  added it before this version, remove it and add it again to get the new icon.

EveryOS 2026.12.1-beta.2 fixes system package updates on beta versions.

- Install system and security updates from Updates again. On any beta, they stopped with
  "Unsupported installed EveryOS version" before APT started.
- Installing BorgBackup, Tailscale, NetBird, file sharing and disk tools from EveryOS failed
  on betas for the same reason and works again.
- Stable versions were not affected.

EveryOS 2026.12.1-beta.1 adds Backup & Recovery to Docker and introduces calendar versions.

- Open Docker → Backup & Recovery to back up, verify and restore the data of an app
  installed from the store. Restoring changes only the selected app and makes a safety
  backup first.
- Administrators can also back up offline Docker volumes. Each copy is verified with
  SHA-256 and restores into a new volume with its original owners and permissions.
  Existing volumes are never overwritten.
- Stop the containers that use a volume before backing it up. EveryOS does not stop them
  for you. Volume backups stay on this server without automatic retention or an off-site copy.
- If a volume job is interrupted, the agent removes its unfinished files and temporary
  container.
- This release includes security fixes in Hono 4.13.26 and mysql2 3.25.0.
- Versions now use the year, the month and a release number within that month. This beta
  follows 0.1.63 and installs through the optional beta channel on 0.1.61 or later.

EveryOS 0.1.63 improves mobile file handling, Text Editor and update history.

- Tap a file or folder to open it on a phone. Hold an item or tap its actions button
  to open the menu. Scrolling cancels a pending hold.
- Open Text Editor directly or tap a text file on iPhone. If startup stalls for
  15 seconds, a direct launch offers Reload. Files with an access grant open in
  the built-in editor. Use a hostname or IPv4 address with WebKit because literal
  IPv6 addresses can still block translation requests.
- Update Text Editor to 1.0.3 in the store for mobile controls that fit narrow screens.
  An untouched blank tab no longer prompts you to save it after session recovery.
- Expand a row in Updates → History to see installed, updated and removed packages.
  Package icons, version changes and release notes appear when available. Older jobs
  may have incomplete details.
- This release includes security fixes in Vite 8.3.7 and semver 6.3.2 and 7.8.6.
  The five standalone SDK packages ship together as version 1.1.6.
- Both 0.1.63 betas can upgrade through the regular stable update. Automatic diagnostics
  and written feedback remain disabled in production.

EveryOS 0.1.63-beta.2 fixes Text Editor startup on iPhone.

- Open Text Editor from the mobile launcher or tap a text file. WebKit can now load
  translations from the installed app's own package.
- If Text Editor takes more than 15 seconds to start, the built-in editor opens the
  selected file when access has been granted. A direct launch offers a Reload button.
- Use a hostname or IPv4 address with WebKit. Literal IPv6 addresses can still block
  translation requests in the installed editor.
- The stable channel and official app catalog are unchanged. Automatic diagnostics and
  written feedback remain disabled in production.

EveryOS 0.1.63-beta.1 improves mobile file handling and package history.

- Tap a file or folder to open it on a phone. Hold an item or tap its actions button to
  open the menu. Scrolling cancels a pending hold.
- Open plain text in the installed Text Editor or the built-in editor. Use Back to return
  to the same folder. The built-in editor asks before discarding unsaved edits.
- In Updates → History, expand a row to see updated, installed and removed packages.
  Package icons, version changes and release notes appear when available. Older jobs may
  have incomplete details.
- Apply security fixes in Vite 8.3.7 and both branches of semver used by the build
  tools (6.3.2 and 7.8.6).
- This beta is available through the optional beta channel. Automatic diagnostics and
  written feedback remain disabled in production.

EveryOS 0.1.62 brings Installed software to the stable channel.

- View APT packages and system-installed Snap and Flatpak apps in Updates. Where evidence
  is available, see when a program was last used and how that was determined.
- Select removable programs in bulk and preview the effects before confirming removal.
  EveryOS protects essential packages and checks the plan again before applying it.
- Click a program for details and an optional summary from a configured AI assistant.
  Right-click for Info, Remove, or Update when available.
- Collapse command output after a package operation ends. The result stays visible,
  and the output opens automatically when the next operation starts.
- Update from 0.1.62-beta.3 through the regular stable update. Automatic diagnostics
  and written feedback remain disabled in production.
- The standalone SDK packages ship together as version 1.1.5.

EveryOS 0.1.62-beta.3 improves Installed software actions and update output.

- Click a program to open its details and AI summary.
- Right-click a program for Info, Remove, and Update when available. Update and removal use
  the existing confirmation flows.
- Collapse output after a package job finishes. The output opens automatically for the next job.

EveryOS 0.1.62-beta.2 adds bulk selection and program details to Installed software.

- Select individual programs or all visible removable programs. Preview and confirm a separate
  removal plan for each package manager.
- Right-click a program or use its details button to view its package ID, version, size,
  installation or update date, and evidence of last use.
- Generate a short explanation of what the selected program does with a configured AI assistant.
- This signed pre-release is available through the optional beta channel.

EveryOS 0.1.62-beta.1 adds Installed software to the Updates app.

- View APT packages and system-installed Snap and Flatpak apps in one place. Switch to the
  full package view to include dependencies. Where the host provides evidence, the list
  shows last use and its source.
- Review what a removal would affect before confirming. The agent checks the plan again
  before acting and protects essential, system and EveryOS packages.
- Run supported Snap and Flatpak upgrades through the existing update jobs and history.
- Install this pre-release from an opted-in EveryOS 0.1.61 or later installation.
  Automatic error reporting and written feedback remain disabled in production.

EveryOS 0.1.61 adds an optional beta channel for signed EveryOS updates.

- An administrator can enable the beta channel in Updates with linked Linux sudo authorization.
  The channel is off by default and future betas appear separately from stable updates.
- Installing a beta requires an explicit action. The updater verifies the package signature,
  creates a backup, and restores the previous installation if the update fails.
- Disabling the beta channel stops new beta offers. An installed beta can move to the next stable
  version using the regular updater.
- Automatic error reporting and written feedback remain disabled in production in this release
  while the privacy notice is reviewed.
- The standalone SDK packages ship together as version 1.1.4.

EveryOS 0.1.60 fixes opening Terminal in personal folders on installed Linux systems.

- Open Terminal in Desktop or another personal folder as the linked Linux account. A private
  mount makes the selected EveryOS storage available to that shell with its existing data.
- Personal-folder terminals use an isolated user namespace. Use a regular Terminal window for
  commands that require sudo.
- Package qualification tests exercise a real Terminal on installed amd64 and arm64 systems,
  including file reads and writes and isolation from other host processes.
- The standalone SDK packages ship together as version 1.1.3.

EveryOS 0.1.59 improves Terminal and session recovery.

- Open Terminal from the desktop background, a Files window, or a folder's context menu to start
  in that directory, subject to the linked Linux account's filesystem permissions.
- Lock keeps the current Terminal shell available for reattachment by the same browser session.
  Reconnecting restores output from the last received byte where it is still buffered.
- Requests paused by a session lock can retry after unlocking without clearing the desktop session.
- The standalone SDK packages ship together as version 1.1.2.
- Update security-sensitive dependencies. Notes, Markdown Editor, and Whiteboard receive patch
  releases containing the updated HTML sanitizer.

EveryOS 0.1.58 improves external disk maintenance and keeps application windows stable.

- Disk Utility 1.1.1 can prepare externally mounted disks for formatting after native target
  confirmation. Every volume on the physical disk must unmount safely before formatting begins.
  Open files, changed mounts, protected storage and unsupported mount layouts stop the operation.
- External and soft read-only volumes can be mounted writable through the existing account-aware
  EveryOS mount manager. Hardware/kernel write protection, filesystem checks and Unix ownership
  remain enforced. External mount configuration and unrelated services are retained.
- Refreshing the application catalog no longer reloads an unchanged application iframe. Disk
  selection, operation drafts and visible errors survive background inventory updates.
- System and user-home mount protections cover additional critical paths. Native ARM64 disposable
  loop qualification verifies seven external-mount scenarios, including real linked-user writes.
- Standalone SDK archives advance together to 1.1.1 because their generator embeds the new host
  release. Changed app bundles receive their own patch versions; published versions stay immutable.

These host and privileged-agent changes require this EveryOS update. Disk Utility never clears
hardware/device write protection or forces a busy volume to unmount. See docs/disk-utility.md.

EveryOS 0.1.57 adds protected disk maintenance through the official Disk Utility app.

- Storage lists read-only and write-protected devices, detects external mount/remount changes and
  keeps device capacity visible when filesystem metadata is inaccessible. Disk metadata is read
  by the privileged agent; unmeasured usage stays unknown.
- Disk Utility 1.1.0 adds physical disk and partition graphics, EXT4/exFAT/FAT32/NTFS/XFS/Btrfs
  formatting, GPT/MBR partition management, supported offline resizing, managed mounts, checks
  and conservative repairs, SMART, read-only benchmarks, cloning and raw images. Supported
  single-namespace NVMe devices can expose confirmed hardware block sanitize.
- Operations follow real device, operating-system and dependency capabilities. System, active
  storage and Docker dependencies remain protected; device write protection is never cleared.
  Native target entry, explicit consent, sudo authorization, exclusive access, live jobs and audit
  evidence guard maintenance. Interrupted writes are marked partial and never silently resumed.
- The new elevated storage:disks.manage app permission needs administrator approval. Existing app
  installations retain their granted permissions until an administrator explicitly approves it.
- Closing Terminal during its initial connection now ends the opening shell explicitly. A shell
  whose ID was never announced is not retained as an unreachable detached session.
- Rebuilt official applications receive patch versions because the shared SDK module changes
  their bundled bytes. Previously published package versions and signatures remain immutable.
- All five standalone SDK packages are aligned at 1.1.0. SDK packaging rejects mixed versions
  before producing archives, preventing the CI verification failure from the partial version bump.

Disk Utility requires this host update for its new privileged-agent operations. Native maintenance
is available on supported ARM64/AMD64 Linux installations; development mode does not mutate disks.
See docs/disk-utility.md for the operation matrix, recovery behavior and qualification limits.

EveryOS 0.1.56 fixes shared-folder setup and adds permanent Quick Share link deletion.

- Creating an NFS or SMB shared folder now sends only the approved folder fields to the Linux
  account worker. This fixes the generic system-operation error that prevented folder sharing.
- Quick Share offers separate Revoke and Delete actions. Delete permanently removes the link,
  sharing record and access grants, including inactive links, while keeping shared and received
  files. Revoking a link still keeps its record in the list.
- Desktop file names keep their position and fitted font size on hover, selection and keyboard
  focus. Long names remain available in the tooltip and accessible label.
- Files dragged into the Shelf's inner drop area are accepted by the browser and added as
  references without moving their source files.
- Touch and hold in Terminal opens copy, paste and text-selection actions. A normal text field
  supports native selection and manual paste when browser clipboard access is unavailable.

Quick Share API clients that need revocation without deleting the record should use
POST /api/sharing/quick/:id/revoke. DELETE /api/sharing/quick/:id now removes the record.
Both actions retain owner checks, file-write permission, CSRF protection and explicit confirmation.

EveryOS 0.1.55 adds Network Sharing to Files and Settings.

- Connect to NFS, SMB and SFTP folders from Files. Native Linux mounts use managed systemd
  units and on-demand automounts; SFTP verifies the server's SSH fingerprint before authentication.
- Share selected local folders through NFS or encrypted, authenticated SMB using the linked
  Linux account's permissions. Confirmed setup installs missing dependencies and manages only
  EveryOS-owned configuration while retaining existing host services and settings.
- Send selected files or receive uploads through expiring, revocable Quick Share links and QR
  codes. Guests use a browser without an EveryOS account on a private network over HTTPS.
  Passwords, one-time access and transfer quotas are available.
- Network file operations reuse Files previews, editing, copying and transfer progress. Discovery
  uses mDNS; existing Tailscale and NetBird status helps identify private-network addresses.
- Saved credentials are encrypted, resources belong to their creating account, and Linux identity
  changes clean up that account's managed resources before committing the change.
- Network Sharing includes all ten interface languages and phone-sized layouts. Loading indicators
  stay compact and centered when opening the section or installing dependencies.

Native sharing requires AMD64/ARM64 Linux with systemd. Managing host mounts, exports and services
requires a linked Linux account with unlocked sudo. Sharing does not configure router ports,
firewall rules or public tunnels. See docs/network-sharing.md for protocol and recovery details.

For installations older than 0.1.49, a host administrator must apply the package-service migration
before updating through an older restricted EveryOS worker:
https://github.com/goktugcy/everyos/blob/main/docs/updates.md#existing-installations-affected-by-the-old-unit-policy.
Wait for all APT/dpkg/initramfs and EveryOS release operations to finish before changing or
restarting package services. Reloading systemd alone does not replace a running service namespace.
Existing damaged boot images still require administrator verification and recovery outside EveryOS.

EveryOS 0.1.54 improves Tailscale and NetBird connection reliability and Remote Access status.

- Secure registration-key delivery now works with both VPN clients on Linux. Keys remain transient
  and are kept out of command-line arguments, environment variables, named files and EveryOS logs.
- Exit-node use and exit-node advertisement are shown separately. A Pi offering an exit node no
  longer appears to be missing that role merely because it is not using another exit node.
  Unreadable telemetry is shown as Unknown, and Tailscale administrator-approval states are explicit.
- Reconnecting a registered Tailscale device preserves its SSH, advertised subnet and exit-node
  preferences. Leave the registration-key field empty for an already registered device; EveryOS
  does not reset existing preferences or bypass provider approval to complete a connection.
- Saved NetBird settings now apply to an already connected client through an explicitly confirmed
  reconnect. The confirmation explains possible temporary access loss. Other VPN connections stay
  unchanged, and a second provider also requires conflict consent while the first is connecting.
- Connection failures distinguish key delivery, rejected keys, identity conflicts, certificates,
  policy restrictions, service availability and network problems without exposing private output.
  Unreadable peer lists remain errors, and the Tailscale screen shows refresh errors alongside
  retained data instead of presenting missing details as No or unlimited key validity.
- Settings follow refreshed server configuration while preserving unsaved local edits. Remote
  Access and peer-list loading now use the same compact indicator as other Settings sections,
  with clear exit-node labels on desktop and mobile in both Turkish and English.

For installations older than 0.1.49, a host administrator must apply the package-service migration
before updating through an older restricted EveryOS worker:
https://github.com/goktugcy/everyos/blob/main/docs/updates.md#existing-installations-affected-by-the-old-unit-policy.
Wait for all APT/dpkg/initramfs and EveryOS release operations to finish before changing or
restarting package services. Reloading systemd alone does not replace a running service namespace.
Existing damaged boot images still require administrator verification and recovery outside EveryOS.
