#!/bin/sh
# Pass the official Linux x64 OpenCode 1.19.6 binary after verifying its release archive.
set -eu
umask 077
binary=$(realpath "$1")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home" "$work/project"

probe() {
  timeout 25 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
    --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
    --tmpfs /tmp --bind "$work" "$work" --setenv HOME "$work/home" --setenv PATH /usr/bin \
    --setenv OPENCODE_DISABLE_AUTOUPDATE true --chdir "$work/project" \
    --ro-bind "$binary" /opencode /opencode "$@"
}

version=$(probe --version)
test "$version" = 1.19.6
node --input-type=module - "$work" <<'JS'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const work = process.argv[2]
const directory = join(work, 'project')
const sessionID = 'ses_fixture'
const created = Date.parse('2026-01-01T12:00:00Z')
const model = { providerID: 'fixture', modelID: 'fixture' }
const agent = 'fixture'
const user = { id: 'msg_1', sessionID, role: 'user', time: { created }, model, agent }
const assistant = {
  id: 'msg_2', sessionID, role: 'assistant', time: { created: created + 3 },
  parentID: user.id, ...model, mode: 'fixture', agent, path: { cwd: directory, root: directory },
  cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
}
const text = (info, id, text) => ({ id, messageID: info.id, sessionID, type: 'text', text })
const input = {
  info: {
    id: sessionID, slug: 'fixture', version: '1.19.6', projectID: 'global', title: 'Fixture',
    directory, time: { created, updated: created + 3 },
  },
  messages: [
    { info: user, parts: [text(user, 'prt_1', 'Synthetic question')] },
    { info: assistant, parts: [text(assistant, 'prt_2', 'Synthetic answer')] },
  ],
}
writeFileSync(join(work, 'fixture.json'), JSON.stringify(input))
JS

probe import "$work/fixture.json" --pure
probe export ses_fixture --pure > "$work/session.json"
for run in first repeat; do
  node dist/apps/cli/index.js import --source opencode --path "$work/session.json" \
    --home "$work/memrova" --root "$work/project" --project fixture --profile fixture \
    --consent --local --json > "$work/$run.json"
done

node --input-type=module - "$work" <<'JS'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const work = process.argv[2]
const read = (file) => JSON.parse(readFileSync(join(work, `${file}.json`), 'utf8'))
const exported = read('session')
assert.equal(exported.info.version, '1.19.6')
assert.deepEqual(exported.messages.map(({ info }) => info.id), ['msg_1', 'msg_2'])
assert.deepEqual(exported.messages.flatMap(({ parts }) => parts.map(({ text }) => text)), [
  'Synthetic question', 'Synthetic answer',
])
const first = read('first')
assert.equal(first.stopped, null)
assert.equal(first.added, 2)
assert.equal(first.bySourceRole['opencode:user'].added, 1)
assert.equal(first.bySourceRole['opencode:assistant'].added, 1)
const repeat = read('repeat')
assert.equal(repeat.stopped, null)
assert.equal(repeat.added, 0)
assert.equal(repeat.known, 2)
console.log('OpenCode 1.19.6 exported two synthetic messages. Memrova imported both and deduplicated the repeat.')
JS
