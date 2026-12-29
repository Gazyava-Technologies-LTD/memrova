#!/bin/sh
# Build two local revisions and exercise their installed packages in a disposable Linux namespace.
# Set MEMROVA_EXPECTED_SHA256 to the CI digest to reject an unexpected candidate before installation.
set -eu
umask 077

if [ "$#" -ne 2 ] || [ "$(node -p 'process.platform + ":" + process.arch')" != linux:x64 ]; then
  echo 'Usage on Linux x64: sh tests/lifecycle-linux.sh BASE_REV CANDIDATE_REV' >&2
  exit 2
fi
repo=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd -P)
base=$(git -C "$repo" rev-parse --verify --end-of-options "$1^{commit}")
candidate=$(git -C "$repo" rev-parse --verify --end-of-options "$2^{commit}")
if [ "$base" = "$candidate" ]; then
  echo 'Choose two different Git revisions.' >&2
  exit 2
fi

node_bin=$(realpath "$(command -v node)")
npm_cli=$(realpath "$(command -v npm)")
test "$(basename "$npm_cli")" = npm-cli.js
npm_root=$(dirname "$(dirname "$npm_cli")")
work=$(mktemp -d /tmp/memrova-lifecycle.XXXXXX)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home" "$work/config" "$work/cache" "$work/data" "$work/run" "$work/tmp"
printf 'lifecycle:x:%s:%s:Lifecycle fixture:%s:/usr/bin/sh\n' "$(id -u)" "$(id -g)" "$work/home" > "$work/passwd"
printf 'lifecycle:x:%s:\n' "$(id -g)" > "$work/group"
export HOME="$work/home" XDG_CONFIG_HOME="$work/config" XDG_CACHE_HOME="$work/cache"
export XDG_DATA_HOME="$work/data" XDG_RUNTIME_DIR="$work/run" TMPDIR="$work/tmp"
export npm_config_userconfig="$work/user.npmrc" npm_config_globalconfig="$work/global.npmrc"
export npm_config_cache="$work/npm-cache" npm_config_registry=https://registry.npmjs.org
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1
unset NPM_TOKEN NODE_AUTH_TOKEN DBUS_SESSION_BUS_ADDRESS GNOME_KEYRING_CONTROL
: > "$npm_config_userconfig"
: > "$npm_config_globalconfig"

build() {
  label=$1
  rev=$2
  mkdir "$work/$label" "$work/$label/source" "$work/$label/package"
  git -C "$repo" archive --format=tar --output="$work/$label/source.tar" "$rev"
  (
    cd "$work/$label/source"
    # Match the release checkout inside the private scratch directory. The profile keeps umask 077.
    umask 022
    tar xf ../source.tar
    test "$(node -p 'process.version.slice(1)')" = "$(cat .node-version)"
    test "pnpm@$(pnpm --version)" = "$(node -p 'require("./package.json").packageManager')"
    pnpm install --frozen-lockfile --store-dir "$work/pnpm-store" >&2
    pnpm build >&2
    pnpm build:web >&2
    name=$(npm pack --ignore-scripts --silent --pack-destination "$work/$label/package")
    if [ "$label" = candidate ] && [ -n "${MEMROVA_EXPECTED_SHA256:-}" ]; then
      digest=$(sha256sum "$work/$label/package/$name")
      if [ "${digest%% *}" != "$MEMROVA_EXPECTED_SHA256" ]; then
        echo 'The candidate package differs from the expected SHA-256.' >&2
        exit 1
      fi
    fi
    printf '%s\n' "$work/$label/package/$name" > "$work/$label/archive-path"
  )
  printf '%s revision %s\n' "$label" "$rev"
  npm install --prefix "$work/$label/reference" --ignore-scripts --no-audit --no-fund \
    "$(cat "$work/$label/archive-path")"
}

build base "$base"
build candidate "$candidate"

# Only dependency preparation above has registry access. The lifecycle runs with loopback only.
set -- --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
  --ro-bind "$work/passwd" /etc/passwd --ro-bind "$work/group" /etc/group \
  --tmpfs /tmp --bind "$work" "$work" --chdir "$work" \
  --ro-bind "$node_bin" /tools/node --ro-bind "$npm_root" /tools/npm \
  --ro-bind "$repo/tests/lifecycle.mjs" /lifecycle.mjs \
  --setenv HOME "$HOME" --setenv PATH /tools:/usr/bin --setenv USER lifecycle --setenv LOGNAME lifecycle \
  --setenv XDG_CONFIG_HOME "$XDG_CONFIG_HOME" --setenv XDG_DATA_HOME "$XDG_DATA_HOME" \
  --setenv XDG_CACHE_HOME "$XDG_CACHE_HOME" --setenv XDG_RUNTIME_DIR "$XDG_RUNTIME_DIR" \
  --setenv TMPDIR "$TMPDIR" --setenv npm_config_cache "$npm_config_cache" \
  --setenv npm_config_userconfig "$npm_config_userconfig" \
  --setenv npm_config_globalconfig "$npm_config_globalconfig"

if [ "${LIFECYCLE_COLLECTORS:-0}" = 1 ]; then
  set -- "$@" --ro-bind "$repo/tests/multi-source.mjs" /multi-source.mjs --setenv LIFECYCLE_COLLECTORS 1
fi

if [ -n "${LIFECYCLE_SECRET_SERVICE_ROOT:-}" ]; then
  keyring_root=$(realpath "$LIFECYCLE_SECRET_SERVICE_ROOT")
  test -x "$keyring_root/usr/bin/gnome-keyring-daemon"
  set -- "$@" --ro-bind "$keyring_root" /secret-service \
    --setenv LIFECYCLE_KEYRING /secret-service/usr/bin/gnome-keyring-daemon \
    --setenv LIFECYCLE_KEYRING_LIBS /secret-service/usr/lib/x86_64-linux-gnu
elif [ -x /usr/bin/gnome-keyring-daemon ]; then
  set -- "$@" --setenv LIFECYCLE_KEYRING /usr/bin/gnome-keyring-daemon
fi

bwrap "$@" /usr/bin/timeout 120 /usr/bin/sh -eu -c '
  if [ -n "${LIFECYCLE_KEYRING:-}" ]; then
    exec dbus-run-session -- /usr/bin/sh -eu -c '\''
      head -c 36 /dev/urandom | base64 | LD_LIBRARY_PATH="${LIFECYCLE_KEYRING_LIBS:-}" "$LIFECYCLE_KEYRING" --unlock --components=secrets > /dev/null
      exec /tools/node /lifecycle.mjs "$1"
    '\'' sh "$1"
  fi
  exec /tools/node /lifecycle.mjs "$1"
' sh "$work"
