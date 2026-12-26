#!/bin/sh
# Run the installed build against synthetic history in an empty Linux namespace.
set -eu
umask 077

if [ "$#" -gt 1 ] || [ "$(node -p 'process.platform')" != linux ]; then
  echo 'Usage on Linux: sh tests/local-only-linux.sh [BUILT_CHECKOUT]' >&2
  exit 2
fi
repo=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd -P)
build=$(realpath "${1:-$repo}")
node_bin=$(realpath "$(command -v node)")
test -r "$build/dist/apps/cli/index.js"
test -d "$build/node_modules"
test -x /usr/bin/strace
command -v bwrap > /dev/null

work=$(mktemp -d /tmp/memrova-local-only.XXXXXX)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home" "$work/config" "$work/runtime" "$work/cache"

bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
  --tmpfs /tmp --bind "$work" "$work" --chdir "$work" \
  --ro-bind "$node_bin" /tools/node --ro-bind "$repo/tests/local-only.mjs" /local-only.mjs \
  --ro-bind "$build/dist" /memrova/dist --ro-bind "$build/node_modules" /memrova/node_modules \
  --ro-bind "$build/package.json" /memrova/package.json \
  --setenv PATH /tools:/usr/bin --setenv HOME "$work/home" --setenv XDG_CONFIG_HOME "$work/config" \
  --setenv XDG_RUNTIME_DIR "$work/runtime" --setenv XDG_CACHE_HOME "$work/cache" \
  --setenv XDG_DATA_HOME "$work/home" --setenv GIT_CONFIG_NOSYSTEM 1 \
  /usr/bin/timeout 90 /tools/node /local-only.mjs "$work"
