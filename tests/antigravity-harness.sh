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
    --tmpfs /tmp --bind "$work/home" /home/test --setenv HOME /home/test --setenv PATH /usr/bin \
    --chdir /home/test --ro-bind "$work/agy" /agy /agy "$@"
}
probe --version
probe conversations list --help
probe acp --help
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
