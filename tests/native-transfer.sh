#!/bin/sh
# Linux x64, pinned client binaries, disposable filesystem and loopback only.
set -eu
claude="$(realpath "$1")"
codex="$(realpath "$(command -v codex)")"
node="$(realpath "$(command -v node)")"
timeout 90 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \
  --proc /proc --dev /dev --tmpfs /tmp --tmpfs /home --dir /home/test \
  --ro-bind "$claude" /tools/claude --ro-bind "$codex" /tools/codex --ro-bind "$node" /tools/node \
  --ro-bind "$PWD/dist" /work/dist --ro-bind "$PWD/package.json" /work/package.json \
  --ro-bind "$PWD/skills" /work/skills --ro-bind "$PWD/node_modules" /work/node_modules \
  --ro-bind "$PWD/tests/codex-discovery.mjs" /work/tests/codex-discovery.mjs \
  --ro-bind "$PWD/tests/native-transfer.mjs" /work/tests/native-transfer.mjs \
  --setenv HOME /home/test --setenv PATH /tools:/usr/bin --setenv LANG C.UTF-8 \
  --setenv CODEX_HOME /home/test/codex --setenv CLAUDE_CONFIG_DIR /home/test/claude \
  --setenv CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC 1 --chdir /work /tools/node tests/native-transfer.mjs
