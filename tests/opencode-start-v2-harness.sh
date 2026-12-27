#!/bin/sh
# Usage: sh tests/opencode-start-v2-harness.sh OFFICIAL_LINUX_X64_ARCHIVE [--memrova]
set -eu
umask 077
archive=$(realpath "$1")
mode=${2:-}
repo=$(realpath "$(dirname "$0")/..")
case "$mode" in
  '') set -- ;;
  --memrova)
    node_binary=$(realpath "$(command -v node)")
    test -f "$repo/dist/apps/cli/index.js"
    set -- --ro-bind "$repo" /memrova --ro-bind "$node_binary" /node
    ;;
  *) exit 2 ;;
esac
printf '%s  %s\n' 528ca8f31e1260ac12e3a1898227637fec5254fd0286f0b56dbe740b8ba87217 "$archive" | sha256sum --check
work=$(mktemp -d "${TMPDIR:-/tmp}/memrova-oc2-start.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/home"
tar -xOzf "$archive" opencode > "$work/opencode"
chmod 700 "$work/opencode"

timeout 90 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
  --tmpfs /tmp --bind "$work" /work "$@" --chdir /work \
  --ro-bind "$repo/tests/opencode-live-v2-harness.py" /opencode-live-v2.py \
  --ro-bind "$repo/tests/opencode-start-v2-harness.py" /opencode-start-v2.py \
  --ro-bind "$repo/tests/opencode-start-v2-plugin.js" /fixture-plugin.js \
  --ro-bind "$repo/tests/opencode-start-v2-seed.mjs" /seed.mjs \
  --setenv HOME /work/home --setenv XDG_CONFIG_HOME /work/config --setenv PATH /usr/bin \
  --setenv GIT_CONFIG_COUNT 1 --setenv GIT_CONFIG_KEY_0 init.defaultBranch --setenv GIT_CONFIG_VALUE_0 main \
  --setenv OPENCODE_DISABLE_AUTOUPDATE true /usr/bin/python3 /opencode-start-v2.py "$mode"
