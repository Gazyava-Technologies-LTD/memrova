#!/bin/sh
# Run from the repository root on Linux x64. No global installation.
set -eu
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT
npm install --prefix "$sandbox/tools" --cache "$sandbox/cache" --ignore-scripts --no-audit --no-fund node-linux-x64@24.22.3 pnpm@11.25.0
export PATH="$sandbox/tools/node_modules/.bin:$PATH"
mkdir "$sandbox/source"
tar --exclude=node_modules --exclude=dist --exclude='*.db*' --exclude='*.pem' --exclude='*.key' --exclude='.env*' -cf "$sandbox/src.tar" \
  .node-version package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json vitest.config.ts apps packages tests examples skills LICENSE README*.md docs SECURITY.md CHANGELOG.md ROADMAP.md CONTRIBUTING.md ARCHITECTURE.md site/memrova.svg
cd "$sandbox/source"
tar xf "$sandbox/src.tar"
node -p "process.version+' '+process.release.lts+' ABI '+process.versions.modules"
pnpm --version
pnpm install --store-dir "$sandbox/store" --frozen-lockfile
pnpm check
node tests/crash-recovery.mjs
node tests/sdk-example.mjs
npm run check:pack
npm pack --silent
npm install --prefix "$sandbox/installed" --cache "$sandbox/cache" --no-fund --no-audit ./memrova-*.tgz
export MEMROVA_HOME="$sandbox/synthetic"
"$sandbox/installed/node_modules/.bin/memrova" migrate a b --json
"$sandbox/installed/node_modules/.bin/memrova" status --json
