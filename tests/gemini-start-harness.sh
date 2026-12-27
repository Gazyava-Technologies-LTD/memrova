#!/bin/sh
# Pass the official npm archive for @google/gemini-cli@0.74.1.
set -eu
umask 077
archive=$(realpath "$1")
mode=${2-}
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
tar -xzf "$archive" -C "$work"
repo=$(pwd -P)
case "$mode" in
  '') set -- ;;
  --memrova) set -- --ro-bind "$repo/dist" /work/dist --ro-bind "$repo/package.json" /work/package.json \
    --ro-bind "$repo/node_modules" /work/node_modules --ro-bind "$repo/skills" /work/skills ;;
  *) exit 2 ;;
esac
timeout 60 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \
  --proc /proc --dev /dev --tmpfs /tmp --bind "$work" /fixture "$@" \
  --ro-bind "$repo/tests/gemini-start-harness.mjs" /tests/gemini-start-harness.mjs \
  --ro-bind "$node_binary" /tools/node --setenv PATH /tools:/usr/bin \
  --setenv HOME /fixture/home --chdir /fixture /tools/node /tests/gemini-start-harness.mjs "$mode"
