#!/usr/bin/env bash
# Run only inside a disposable Linux VM. Never accepts an existing block-device target.
set -euo pipefail
if [[ "$(uname -s)" != Linux || "$(id -u)" != 0 || "$#" != 2 ]]; then
  echo 'Usage (root, disposable Linux VM): qualify-disk-utility.sh NODE_BINARY BUNDLED_HARNESS' >&2
  exit 2
fi
TASK_ROOT=$(mktemp -d /tmp/everyos-disk-utility-native-XXXXXXXX)
chmod 700 "$TASK_ROOT"
printf '%s\n' 'EveryOS disposable disk images' > "$TASK_ROOT/.disposable-disk-fixture"
cp "$2" "$TASK_ROOT/qualification.mjs"
truncate -s 1G "$TASK_ROOT/source.img"
truncate -s 1G "$TASK_ROOT/destination.img"
SOURCE_LOOP=$(losetup --find --show --partscan "$TASK_ROOT/source.img")
DEST_LOOP=$(losetup --find --show --partscan "$TASK_ROOT/destination.img")
printf '%s\n' "$TASK_ROOT" > /tmp/everyos-disk-utility-current-fixture
cleanup() {
  losetup --detach "$SOURCE_LOOP" || true
  losetup --detach "$DEST_LOOP" || true
}
trap cleanup EXIT
ulimit -t 180
ulimit -f 6291456
timeout 600 bwrap --ro-bind / / --dev-bind /dev /dev --bind "$TASK_ROOT" "$TASK_ROOT" --proc /proc --unshare-net --unshare-pid --chdir "$TASK_ROOT" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin "$1" --max-old-space-size=512 "$TASK_ROOT/qualification.mjs" "$TASK_ROOT" "$SOURCE_LOOP" "$DEST_LOOP"
