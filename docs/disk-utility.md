# Disk Utility

The existing official app `dev.everyos.disk` now includes a physical-device view alongside folder
analysis and Storage history. It displays physical disks and proportional partitions, free ranges,
capacity, mount state, device write protection and optional SMART health. All maintenance runs in
the existing privileged Linux agent. The API remains unprivileged and the app never opens a host
device or accepts arbitrary host paths, commands, packages or tool arguments.

## Availability and permissions

Production Linux on ARM64 and AMD64 uses the host distribution's native binaries and kernel
capabilities. There are no architecture-specific disk executables or simulated utility operations.
Development mode reports why writes are disabled. Unknown metadata is shown as unknown.

`system:metrics.read` provides inventory. `storage:disks.manage` is a new elevated capability,
requiring explicit administrator approval and `system:manage`. Existing installations do not
silently acquire it during an update. Starting an operation additionally requires a linked Linux
account and an active sudo grant through the existing account-worker authorization. Job access
and cancellation remain limited to the initiating user; cancelling a cancellable job remains
possible after their sudo grant expires.

The agent creates an immutable, user/session-bound plan valid for five minutes. EveryOS native
dialogs show the target path, capacity, model, serial, operation and warnings. The person must type
an exact path plus identity suffix and explicitly confirm. App-provided consent is ignored. Before
execution, the agent re-lists and fingerprints the complete physical target/source families; a
changed identity, mount, geometry, protection or capability invalidates the plan. Plans are used once.

## Dynamic support matrix

Only available actions and formats are offered. Required tools are discovered afresh; filesystem
kernel drivers, minimum device sizes, clean-volume preflight, mounted descendants, device identity,
write protection, holders and protected storage further constrain the matrix.

| Operation        | Implementation and limits                                                                                                                                                                                                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Format           | EXT4 (`e2fsprogs`), exFAT (`exfatprogs`), FAT32 (`dosfstools`), NTFS (`ntfs-3g`), XFS (`xfsprogs`), Btrfs (`btrfs-progs`). Offline writable targets only; partition type is updated for Linux/Windows filesystems. Small devices hide incompatible formats.                                                                                                             |
| Partition tables | GPT and MBR through `sfdisk` (`fdisk`) and kernel reread through `partprobe` (`parted`). Offline physical families only. MBR primary partitions only, at most four; no extended/logical partition editor.                                                                                                                                                               |
| Create/delete    | Explicit sector-aligned, non-overlapping ranges with a leading/trailing safety margin. Deleting requires the actual numbered partition.                                                                                                                                                                                                                                 |
| Resize           | Offline EXT4 and clean NTFS partitions only. Safe minimum checked first; shrink filesystem before partition, grow partition before filesystem. Never moves a partition's start. NTFS schedules a Windows check after resizing: a warning requests `chkdsk`, and dirty/scheduled volumes hide further resizing. No XFS shrink or unsafe Btrfs/unsupported resize claims. |
| Mount/unmount    | Existing UUID-based systemd mount manager; temporary or persistent units, linked-account ownership and read-only options preserved. Unmount also forgets the managed unit. External mounts are observed, never adopted or force-unmounted. Duplicate UUIDs cannot be mounted ambiguously.                                                                               |
| Check            | Offline, non-writing EXT4, exFAT, FAT32, NTFS, XFS and Btrfs checks when their tools exist. NTFS's limited Linux check does not replace Windows `chkdsk`. Tool-reported findings appear as warnings and real diagnostics.                                                                                                                                               |
| Repair           | Conservative offline EXT4, exFAT, FAT32 and XFS repair. No XFS log discard, Btrfs destructive repair or misleading NTFS full-repair control.                                                                                                                                                                                                                            |
| SMART            | `smartctl --all --json --nocheck=standby`; missing metrics stay unknown. No SMART-enable command or invented wear values. Bridge/controller support determines availability.                                                                                                                                                                                            |
| Performance      | Read-only sequential reads (up to 256 MiB/10 seconds) and random 4 KiB reads (up to 512/5 seconds). Actual throughput and IOPS include OS cache; no destructive write benchmark.                                                                                                                                                                                        |
| Clone            | Offline source and target of matching disk/partition kind, distinct physical disks, sufficient capacity, pinned source and exclusive target. Streamed copy with SHA-256 and `fsync`; larger GPT targets require `sgdisk` to relocate the backup header.                                                                                                                 |
| Images           | Raw disk/partition images in `/var/lib/everyos-agent/disk-utility/images`, root-only directories/files, capacity reserve and bounded inventory. No browser-selected host path. Restore verifies the complete SHA-256 before any write; partial image creation is removed. Raw images can contain all source secrets.                                                    |
| Secure erase     | NVMe block sanitize only when the controller advertises it, sanitize telemetry is parseable, and exactly one allocated namespace is present. Controller-wide scope and inability to cancel are explicitly confirmed. No ATA passwords, freeze workarounds, software write-protection clearing or unsupported erase buttons.                                             |
| Labels           | Native filesystem-specific tools and label length/character validation. No option injection through labels.                                                                                                                                                                                                                                                             |
| Safe eject       | Unmounts and forgets only EveryOS-managed volumes in the selected family; fails if still in use. Does not promise hardware power-off or force external users to stop.                                                                                                                                                                                                   |
| Dependencies     | Fixed package allowlist reuses the existing APT policy, safety and pinned-version installer. No generic package/command input. Non-APT hosts expose detection without installation. Device-mapper support is probed separately from the presence of `dmsetup`.                                                                                                          |

## Host protection and exclusive access

The agent maps PID 1 mount information to every physical provider of system and Docker paths,
including LVM/RAID/crypt descendants and Btrfs anonymous device sources. It protects the running
system, boot partitions, swap devices/files, agent/image state, Docker data root and configured
container bind/volume sources, including stopped containers. Stacked and multi-device filesystems
are not edited. Unknown essential storage or inaccessible Docker metadata fails closed.

A single writer lock covers utility jobs and legacy Settings/Storage mount operations. Destructive
tools run through a private device-mapper linear alias that claims the underlying device; tools
retain their own exclusive/mounted-device checks. The alias has a generated identity, root-owned
journal entry and deferred kernel removal. Recovery removes only an exact recorded name/UUID,
never an unexpected holder or foreign mapping. Device nodes are verified using inode, `rdev` and
kernel `diskseq`, then pinned; removal/replacement aborts the job. Hardware/kernel RO is respected
and never cleared. External tools must also obey kernel exclusive-access rules.

`systemd-run` performs only a fixed, validated device-specific udev metadata notification outside
the agent's read-only `/sys` bind. It is not a generic command API. Partition table changes use
`sfdisk --no-reread --no-tell-kernel` on the private alias, avoiding unowned child mappings; the
physical kernel table is reread after exclusive alias release.

## Progress, failure, audit and restart

The app polls active jobs every second and inventory every ten seconds, and offers explicit
refresh. Byte copies show real byte progress. Tools without percentage telemetry show their actual
stage, elapsed time and bounded stdout/stderr. Errors distinguish target replacement, permission,
I/O, protection, unsupported actions, invalid layout, checksum failure and missing dependencies.

Only read checks, benchmark and byte-copy operations are cancellable. Copy cancellation/failure
can leave a partially modified target and is prominently marked. Metadata operations and hardware
sanitize cannot safely be cancelled. Jobs are persisted before destructive writes using synced
files and atomic renames; running jobs become interrupted after agent restart and are never
silently restarted. Partial image files are removed. Unknown NVMe sanitize state retains a global
write quarantine across restarts until the controller positively reports completion/failure.

API audit records cover starts (including refused agent starts), cancellation and terminal state
when polled; terminal evidence is also logged by the root agent even if the app closes. Audit
fields contain job/action/target IDs, state and partial/error flags, never raw tool output or source
file contents. Full bounded tool output is available only to the initiating user with the elevated
app capability. At most 64 job records, 128 image records and 128 live plans are retained.

## Qualification

`apps/agent/src/disk-utility*.test.ts` covers protection/provider mapping, dynamic capabilities,
read-only devices, dirty NTFS, typed contracts, plan binding/expiry/staleness, ownership, writer
locks, cancellation, partial failures and restart quarantine. API/desktop tests cover elevated
permission checks, strict input, privacy, audit and native confirmation. Official app tests cover
partition graphics, hidden unsupported actions, progress, error states and removal safety.

For real Linux testing, bundle `scripts/qualify-disk-utility.ts` using esbuild's Node ESM target
with a `createRequire` banner for bundled CommonJS dependencies, then run
`scripts/qualify-disk-utility.sh NODE_BINARY BUNDLED_HARNESS` as root **inside a new disposable VM**.
The driver creates its own marked root-owned image directory and two loop devices, never accepts
an existing device target, and isolates the harness network and filesystem with bubblewrap. It
requires the distribution tools from the matrix, `fdisk`, `dmsetup`, `bubblewrap`, Node and its
runtime libraries. Allow at least 4 GiB free guest and backing-host space. Always inspect the
report and clean up only the VM and fixtures created for this qualification.

[ARM64 evidence](evidence/disk-utility-20261129/arm64.json) records 46 successful cases with real
filesystem tools on fresh disposable loops: all six formats/labels/checks, conservative repairs,
GPT/MBR partition creation/deletion, EXT4 and clean NTFS shrink/grow, read-only benchmark checksum,
image creation, exact clone/restore checksum, corrupted-image rejection before writes, writer
locking and safe image cancellation. The temporary VM was removed after collecting evidence.
An earlier repeat exhausted backing-host space; the job correctly reported I/O failure with a
partial target, and the clean repeat passed after deleting only owned fixtures.

Native AMD64 hardware/kernel qualification and physical SMART/NVMe sanitize remain unmeasured in
this environment. The attempted AMD64 Node run under QEMU user emulation crashed before running
the harness; it is not counted as a pass. Architecture-independent implementation and packaging
support are not a substitute for those physical-device checks. No owner hardware was formatted,
repartitioned, erased or used for destructive qualification.
