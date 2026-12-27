#!/bin/sh
# Pass the official npm archive for @google/gemini-cli@0.74.1.
set -eu
umask 077
archive=$(realpath "$1")
node_binary=$(realpath "$(command -v node)")
"$node_binary" --input-type=module - "$archive" <<'JS'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
assert.equal(createHash('sha512').update(readFileSync(process.argv[2])).digest('base64'),
  'QeBEtT+qh/1nqv+MxV6gGlGNzitJ0X5B2cy77vmAz35vlcwxYYGua1H7KsSn38MUsEceL7IqV7Ok/kgoAb/ZJg==')
JS
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
repo=$(pwd -P)
profile="$work/home/.gemini"
mkdir -p "$profile" "$work/project"
tar -xzf "$archive" -C "$work"

probe() {
  timeout 25 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
    --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
    --tmpfs /tmp --bind "$work" "$work" --setenv HOME "$work/home" --setenv PATH /usr/bin \
    --ro-bind "$repo" "$repo" --ro-bind "$node_binary" "$node_binary" --chdir "$work/project" \
    "$node_binary" "$work/package/bundle/gemini.js" "$@"
}
registration() {
  "$node_binary" dist/apps/cli/index.js integrations "$1" --source gemini-cli \
    --root "$work/project" --path "$profile" --home "$work/memrova" --json
}

test "$(probe --version)" = '0.74.1'
cat > "$work/original" <<'JSONC'
{
  // Keep the foreign MCP server.
  "mcpServers": {"foreign":{"command":"/usr/bin/true"}}
}
JSONC
cp "$work/original" "$profile/settings.json"
registration plan | grep -q '"status":"add"'
cmp "$work/original" "$profile/settings.json"
registration apply | grep -q '"changed":true'
registration apply | grep -q '"changed":false'
registration verify | grep -q '"verified":true'
probe mcp list > "$work/untrusted" 2>&1
grep 'memrova:.* - Disabled' "$work/untrusted"
test ! -e "$profile/trustedFolders.json"

"$node_binary" --input-type=module - "$profile/trustedFolders.json" "$work/project" <<'JS'
import { writeFileSync } from 'node:fs'
writeFileSync(process.argv[2], JSON.stringify({ [process.argv[3]]: 'TRUST_FOLDER' }))
JS
probe mcp list > "$work/trusted" 2>&1
grep 'memrova:.* - Connected' "$work/trusted"
registration uninstall | grep -q '"changed":true'
registration uninstall | grep -q '"changed":false'
probe mcp list > "$work/uninstalled" 2>&1
grep 'foreign:.* - Disconnected' "$work/uninstalled"
if grep -q memrova "$work/uninstalled"; then exit 1; fi
cmp "$work/original" "$profile/settings.json"
echo 'Gemini CLI 0.74.1 respected workspace trust, connected to Memrova, and preserved the original settings.'
