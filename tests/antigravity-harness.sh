#!/bin/sh
# Linux x64. Pass the untouched upstream archive as the first argument.
set -eu
archive="$(realpath "$1")"
printf '%s  %s\n' 67034c90fbd89a50bf474a1031c2aef8a4af9233ee9bab085a103636cd417ff0 "$archive" | sha256sum --check
work="$(mktemp -d)"
cleanup() {
  node -e 'require("node:fs").rmSync(process.argv[1], {recursive:true,force:true})' "$work"
}
trap cleanup EXIT
mkdir "$work/home" "$work/project"
tar -xOzf "$archive" antigravity > "$work/agy"
chmod 700 "$work/agy"
probe() {
  timeout 12 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
    --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
    --tmpfs /tmp --bind "$work/home" /home/test --bind "$work/project" /project \
    --setenv HOME /home/test --setenv PATH /usr/bin --chdir /project \
    --ro-bind "$work/agy" /agy /agy "$@"
}
test "$(probe --version)" = 1.6.4
probe conversations --help > "$work/conversations-help" 2>&1
grep -q 'list.*List saved conversations' "$work/conversations-help"
if grep -Eiq 'export|transcript' "$work/conversations-help"; then exit 1; fi
probe conversations list --help
probe conversations list 2>&1 | grep -q '^No saved conversations found\.$'
probe acp --help
probe acp --disable-telemetry > "$work/acp.jsonl" <<'JSONL'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"memrova-empty-probe","version":"1"}}}
{"jsonrpc":"2.0","id":2,"method":"session/list","params":{"cwd":"/project"}}
{"jsonrpc":"2.0","id":3,"method":"session/load","params":{"sessionId":"11111111-1111-4111-8111-111111111111","cwd":"/project","mcpServers":[]}}
{"jsonrpc":"2.0","id":4,"method":"session/new","params":{"cwd":"/project","mcpServers":[]}}
JSONL
node --input-type=module - "$work/acp.jsonl" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const lines = readFileSync(process.argv[2], 'utf8').trim().split('\n')
const replies = new Map(lines.map((line) => JSON.parse(line)).map((reply) => [reply.id, reply]))
const handshake = replies.get(1)?.result
assert.equal(handshake?.agentInfo.version, '1.6.4')
assert.equal(handshake.agentCapabilities.loadSession, true)
assert.ok(handshake.agentCapabilities.sessionCapabilities.list)
for (const id of [2, 3, 4]) {
  assert.deepEqual(replies.get(id)?.error, { code: -32000, message: 'Authentication required' })
}
console.log('Antigravity ACP initialized. Session list, load and creation require authentication.')
JS
probe mcp --help
probe plugin --help
probe mcp add --help
probe mcp list --help
probe mcp remove --help

# Only the disposable HOME is writable in the native client namespace.
profile="$work/home/.gemini/config"
registration() {
  node dist/apps/cli/index.js integrations "$1" --source antigravity --root "$work/project" \
    --path "$profile" --home "$work/memrova" --json
}
probe mcp add example -- /usr/bin/true
registration plan | grep -q '"status":"add"'
registration apply | grep -q '"changed":true'
registration apply | grep -q '"changed":false'
probe mcp list > "$work/list" 2>&1
grep -E 'memrova +stdio +enabled +.*index.js mcp --home ' "$work/list"
registration verify | grep -q '"verified":true'
registration uninstall | grep -q '"changed":true'
registration uninstall | grep -q '"changed":false'
probe mcp list > "$work/list" 2>&1
grep -E 'example +stdio +enabled ' "$work/list"
if grep -q memrova "$work/list"; then exit 1; fi
probe mcp remove example
echo 'Antigravity CLI detected the registration. Repeat apply, stdio probe and uninstall passed.'
