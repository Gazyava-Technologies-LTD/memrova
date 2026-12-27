#!/bin/sh
# Usage: sh tests/opencode-registration-harness.sh VERSION OFFICIAL_LINUX_X64_ARCHIVE
set -eu
umask 077
version="$1"
archive=$(realpath "$2")
case "$version" in
  1.19.6)
    checksum=47734e08968b30cc22a0bffb6d9feeed76ad4aa743213a12122040392d09a057
    native_version=1.19.6
    ;;
  2.6.7)
    checksum=528ca8f31e1260ac12e3a1898227637fec5254fd0286f0b56dbe740b8ba87217
    native_version='opencode v2.6.7'
    ;;
  *) exit 2 ;;
esac
printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
repo=$(pwd -P)
node_binary=$(realpath "$(command -v node)")
profile="$work/config/opencode"
mkdir -p "$work/home" "$work/project" "$profile"
tar -xOzf "$archive" opencode > "$work/opencode"
chmod 700 "$work/opencode"

probe() {
  timeout 25 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
    --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
    --tmpfs /tmp --bind "$work" "$work" --setenv HOME "$work/home" --setenv PATH /usr/bin \
    --setenv XDG_CONFIG_HOME "$work/config" --setenv OPENCODE_DISABLE_AUTOUPDATE true \
    --ro-bind "$repo" "$repo" --ro-bind "$node_binary" "$node_binary" \
    --chdir "$work/project" --ro-bind "$work/opencode" /opencode "$@"
}
registration() {
  "$node_binary" dist/apps/cli/index.js integrations "$1" --source opencode --harness-version "$version" \
    --root "$work/project" --path "$profile" --home "$work/memrova" --json
}

native_list() {
  if test "$version" = 1.19.6; then
    output=$(probe /opencode mcp list --pure 2>&1)
    printf '%s\n' "$output" | "$node_binary" --input-type=module -e '
      import { readFileSync } from "node:fs";
      import { stripVTControlCharacters } from "node:util";
      process.stdout.write(stripVTControlCharacters(readFileSync(0, "utf8")));
    '
    return
  fi
  # V2 starts MCP connections asynchronously. Keep its disposable server in the same namespace.
  probe /usr/bin/sh -c '
    for attempt in 1 2 3 4 5 6 7 8; do
      output=$(/opencode mcp list) || exit 1
      if printf "%s\n" "$output" | grep -Eq "$1"; then
        printf "%s\n" "$output"
        exit 0
      fi
      sleep 1
    done
    printf "%s\n" "$output" >&2
    exit 1
  ' opencode-list "$1"
}

test "$(probe /opencode --version)" = "$native_version"
case "$version" in
  1.19.6)
    servers='"mcp":{"foreign":{"type":"local","command":["/usr/bin/true"],"enabled":false}}'
    ;;
  2.6.7)
    servers='"mcp":{"servers":{"foreign":{"type":"local","command":["/usr/bin/true"],"disabled":true}}}'
    ;;
esac
printf '{\n  "$schema": "https://opencode.ai/config.json",\n  // Keep the foreign MCP server.\n  %s\n}\n' \
  "$servers" > "$work/original"
cp "$work/original" "$profile/opencode.jsonc"
registration plan | grep -q '"status":"add"'
cmp "$work/original" "$profile/opencode.jsonc"
registration apply | grep -q '"changed":true'
registration apply | grep -q '"changed":false'
registration verify | grep -q '"verified":true'
native_list 'memrova[[:blank:]]+connected' > "$work/mcp-installed"
grep -E 'memrova[[:blank:]]+connected' "$work/mcp-installed"
grep -E 'foreign[[:blank:]]+disabled' "$work/mcp-installed"
registration uninstall | grep -q '"changed":true'
registration uninstall | grep -q '"changed":false'
native_list 'foreign[[:blank:]]+disabled' > "$work/mcp-uninstalled"
grep -E 'foreign[[:blank:]]+disabled' "$work/mcp-uninstalled"
if grep -q memrova "$work/mcp-uninstalled"; then exit 1; fi
cmp "$work/original" "$profile/opencode.jsonc"
printf 'OpenCode %s connected to the Memrova stdio server. Repeat apply, verify and uninstall passed.\n' "$version"
