#!/bin/sh
# Pass the official Linux x64 OpenCode 2.6.7 release archive.
set -eu
umask 077
archive=$(realpath "$1")
printf '%s  %s\n' 528ca8f31e1260ac12e3a1898227637fec5254fd0286f0b56dbe740b8ba87217 "$archive" | sha256sum --check
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home" "$work/project"
tar -xOzf "$archive" opencode > "$work/opencode"
chmod 700 "$work/opencode"

probe() {
  timeout 25 bwrap --die-with-parent --unshare-all --clearenv --ro-bind /usr /usr \
    --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
    --tmpfs /tmp --bind "$work" "$work" --setenv HOME "$work/home" --setenv PATH /usr/bin \
    --setenv OPENCODE_DISABLE_AUTOUPDATE true --chdir "$work/project" \
    --ro-bind "$work/opencode" /opencode /opencode "$@"
}

test "$(probe --version)" = 'opencode v2.6.7'
node --input-type=module - "$work" <<'JS'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const work = process.argv[2]
const created = Date.parse('2026-01-01T12:00:00Z')
const assistant = {
  id: 'msg_reply', type: 'assistant', agent: 'build', model: { id: 'fixture', providerID: 'fixture' },
  content: [{ type: 'text', text: 'Synthetic answer' }, { type: 'reasoning', text: 'Hidden reasoning' }],
  time: { created: created + 3, completed: created + 4 },
}
const data = {
  info: {
    id: 'ses_fixture', projectID: 'global', title: 'Fixture', location: { directory: join(work, 'project') },
    time: { created, updated: created + 6 }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  },
  messages: [
    { id: 'msg_prompt', type: 'user', text: 'Synthetic question', time: { created } },
    assistant,
    { ...assistant, id: 'msg_unfinished', time: { created: created + 5 } },
  ],
}
writeFileSync(join(work, 'fixture.json'), JSON.stringify(data))
JS

probe session import "$work/fixture.json" --standalone
probe session export ses_fixture --standalone > "$work/session.json"
for run in first repeat; do
  node dist/apps/cli/index.js import --source opencode --path "$work/session.json" \
    --home "$work/memrova" --root "$work/project" --project fixture --profile fixture \
    --consent --local --json > "$work/$run.json"
done

node --input-type=module - "$work" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const work = process.argv[2]
const read = (file) => JSON.parse(readFileSync(join(work, `${file}.json`), 'utf8'))
const exported = read('session')
assert.equal(exported.info.version, undefined)
assert.equal(exported.info.location.directory, join(work, 'project'))
assert.deepEqual(exported.messages.map(({ id }) => id), ['msg_prompt', 'msg_reply'])
assert.equal(exported.messages[1].content[1].text, 'Hidden reasoning')
const first = read('first')
assert.equal(first.stopped, null)
assert.equal(first.added, 2)
assert.equal(first.bySourceRole['opencode:user'].added, 1)
assert.equal(first.bySourceRole['opencode:assistant'].added, 1)
const repeat = read('repeat')
assert.equal(repeat.stopped, null)
assert.equal(repeat.added, 0)
assert.equal(repeat.known, 2)
const db = new DatabaseSync(join(work, 'memrova', 'local.db'), { readOnly: true })
const rows = db.prepare('SELECT redacted_text FROM messages WHERE stream = ? ORDER BY seq').all('project:fixture')
assert.deepEqual(rows.map(({ redacted_text }) => redacted_text), ['Synthetic question', 'Synthetic answer'])
db.close()
console.log('OpenCode 2.6.7 exported two synthetic messages. Memrova stored visible text and deduplicated the repeat.')
JS
