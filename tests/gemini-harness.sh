#!/bin/sh
# Pass a disposable directory with @google/gemini-cli-core@0.74.1 installed.
set -eu
umask 077
sdk=$(realpath "$1")
node_bin=$(command -v node)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home" "$work/project" "$work/profile"

bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
  --tmpfs /tmp --bind "$work" "$work" --ro-bind "$sdk/node_modules" "$sdk/node_modules" \
  --setenv HOME "$work/home" --setenv PATH /usr/bin --chdir "$sdk" \
  --ro-bind "$node_bin" /node /node --input-type=module - "$work" > "$work/path" <<'JS'
import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ChatRecordingService, loadConversationRecord } from '@google/gemini-cli-core'

const version = JSON.parse(readFileSync('node_modules/@google/gemini-cli-core/package.json', 'utf8')).version
assert.equal(version, '0.74.1')
const work = process.argv[2]
const root = join(work, 'project')
const recorder = new ChatRecordingService({
  promptId: '11111111-2222-4333-a444-555555555555',
  config: { getProjectRoot: () => root, storage: { getProjectTempDir: () => join(work, 'profile') } },
})
await recorder.initialize(undefined, 'main')
recorder.recordMessage({ id: 'one', type: 'user', content: [{ text: 'Synthetic question' }] })
recorder.recordMessage({ id: 'removed', type: 'gemini', content: 'Synthetic discarded answer' })
recorder.rewindTo('removed')
recorder.recordMessage({ id: 'two', type: 'gemini', content: [{ text: 'Synthetic visible answer' }] })
const path = recorder.getConversationFilePath()
assert.match(readFileSync(path, 'utf8'), /"\$rewindTo":"removed"/)
const loaded = await loadConversationRecord(path)
assert.deepEqual(loaded.messages.map(({ id }) => id), ['one', 'two'])
const { sessionId, projectHash, startTime, lastUpdated, messages } = loaded
writeFileSync(join(work, 'legacy.json'), JSON.stringify({ sessionId, projectHash, startTime, lastUpdated, messages }, null, 2))
assert.equal((await loadConversationRecord(join(work, 'legacy.json'))).messages.length, 2)
console.log(path)
JS

session=$(cat "$work/path")
node dist/apps/cli/index.js import --source gemini-cli --path "$session" \
  --home "$work/memrova" --root "$work/project" --project fixture --profile fixture \
  --consent --local --json > "$work/first.json"
node dist/apps/cli/index.js import --source gemini-cli --path "$work/legacy.json" \
  --home "$work/memrova" --root "$work/project" --project fixture --profile fixture \
  --consent --local --json > "$work/repeat.json"

node --input-type=module - "$work" <<'JS'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const work = process.argv[2]
const read = (file) => JSON.parse(readFileSync(join(work, `${file}.json`), 'utf8'))
const first = read('first')
assert.equal(first.stopped, null)
assert.equal(first.added, 2)
assert.equal(first.bySourceRole['gemini-cli:user'].added, 1)
assert.equal(first.bySourceRole['gemini-cli:assistant'].added, 1)
const repeat = read('repeat')
assert.equal(repeat.stopped, null)
assert.equal(repeat.added, 0)
assert.equal(repeat.known, 2)
console.log('Gemini CLI Core 0.74.1 and Memrova read two visible messages. The legacy JSON replay added zero.')
JS
