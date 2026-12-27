#!/bin/sh
# Usage: sh tests/opencode-live-v2-harness.sh OFFICIAL_LINUX_X64_ARCHIVE [--native-only]
set -eu
umask 077
archive=$(realpath "$1")
mode=${2:-}
repo=$(realpath "$(dirname "$0")/..")
fixture="$repo/tests/opencode-live-v2-harness.py"
case "$mode" in
  --native-only) set -- ;;
  '')
    node_binary=$(realpath "$(command -v node)")
    test -f "$repo/dist/apps/cli/index.js"
    set -- --ro-bind "$repo" "$repo" --ro-bind "$node_binary" /node
    ;;
  *) exit 2 ;;
esac
printf '%s  %s\n' 528ca8f31e1260ac12e3a1898227637fec5254fd0286f0b56dbe740b8ba87217 "$archive" | sha256sum --check
work=$(mktemp -d "${TMPDIR:-/tmp}/memrova-opencode-live-v2.XXXXXX")
work=$(realpath "$work")
trap 'rm -rf "$work"' EXIT
mkdir "$work/home"
tar -xOzf "$archive" opencode > "$work/opencode"
chmod 700 "$work/opencode"

timeout 90 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
  --tmpfs /tmp --bind "$work" "$work" --ro-bind "$fixture" /harness.py "$@" \
  --setenv HOME "$work/home" --setenv XDG_CONFIG_HOME "$work/config" --setenv PATH /usr/bin \
  --setenv OPENCODE_DISABLE_AUTOUPDATE true --chdir "$work" \
  /usr/bin/python3 /harness.py "$repo/dist/apps/cli/index.js"
