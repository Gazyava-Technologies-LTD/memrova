// Exercise a real package change. Only the installed CLI and its installed modules touch this profile.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { digest } from './attachment-fixture.mjs'

export function verifyTransition({ work, options, run, command, installBase, installCandidate }) {
  const home = join(work, 'transition')
  const rolled = join(work, 'rolled-back')
  const recovered = join(work, 'recovered')
  const before = join(work, 'before.mrv')
  const after = join(work, 'after.mrv')
  const journal = join(work, 'current.mrv')
  const key = ['--key-file', join(work, 'restore.key')]
  const fixture = fileURLToPath(new URL('./attachment-fixture.mjs', import.meta.url))
  const cli = (profile, ...args) => JSON.parse(run(...command(profile, ...args)))
  const original = (...args) => cli(home, ...args)
  const versions = (profile) => cli(profile, 'status').databases.map((d) => d.version)
  const schema4 = [4, 4, 4]
  const mixed = [4, 5, 4]
  const refusal = (...args) => {
    const rejected = spawnSync(process.execPath, command(home, ...args), options)
    assert.ifError(rejected.error)
    assert.equal(rejected.status, 1, rejected.stderr)
    assert.match(rejected.stderr, /Operation failed/)
  }
  function inspect(profile, attached) {
    using db = new DatabaseSync(join(profile, 'projects', 'notes.db'), { readOnly: true })
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(
      db
        .prepare('SELECT id FROM messages')
        .all()
        .map((row) => row.id),
      [digest('retain')],
    )
    assert.equal(
      db.prepare("SELECT count(*) n FROM messages_fts WHERE messages_fts MATCH 'purge'").get().n,
      0,
    )
    assert.equal(
      db.prepare("SELECT count(*) n FROM messages_fts WHERE messages_fts MATCH 'retain'").get().n,
      1,
    )
    if (attached) {
      const rows = db.prepare('SELECT message_id,content FROM attachments').all()
      assert.equal(rows.length, 1)
      assert.equal(rows[0].message_id, digest('retain'))
      assert.equal(Buffer.from(rows[0].content).toString(), 'Retained after upgrade')
    } else assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='attachments'").get(), undefined)
  }
  installBase()
  original('migrate', 'notes', 'other')
  assert.deepEqual(versions(home), schema4)
  run(fixture, 'seed')
  original('backup', 'keygen', ...key)
  original('backup', 'create', '--path', before, ...key)
  const verify = (path) => original('backup', 'verify', '--path', path, ...key).databases.map((d) => d.schema)
  assert.deepEqual(verify(before), schema4)
  installCandidate()
  original('migrate')
  assert.deepEqual(versions(home), schema4)
  const path = join(work, 'review.txt')
  for (const [label, text] of [
    ['retain', 'Retained after upgrade'],
    ['purge', 'Remove after backup'],
  ]) {
    writeFileSync(path, text)
    assert.equal(
      original(
        'attachment',
        'add',
        '--project',
        'notes',
        '--root',
        work,
        '--branch',
        'main',
        '--path',
        path,
        '--message',
        digest(label),
        '--consent',
      ).added,
      true,
    )
  }
  assert.deepEqual(versions(home), mixed)
  original('backup', 'create', '--path', after, ...key)
  assert.deepEqual(verify(after), mixed)
  run(fixture, 'erase')
  original('backup', 'journal', '--path', journal, ...key)
  inspect(home, true)
  const hashes = () =>
    ['global.db', 'projects/notes.db', 'projects/other.db'].map((p) => digest(readFileSync(join(home, p))))
  const prior = hashes()
  installBase()
  refusal('migrate')
  refusal('backup', 'verify', '--path', after, ...key)
  const restore = (path, target) => [
    'restore',
    '--path',
    path,
    '--journal',
    journal,
    '--target',
    target,
    ...key,
  ]
  const bad = join(work, 'unsupported')
  refusal(...restore(after, bad))
  assert(!existsSync(bad))
  assert.deepEqual(hashes(), prior)
  original(...restore(before, rolled))
  assert.deepEqual(versions(rolled), schema4)
  inspect(rolled, false)
  installCandidate()
  assert.deepEqual(hashes(), prior)
  original(...restore(after, recovered))
  assert.deepEqual(versions(recovered), mixed)
  inspect(recovered, true)
  inspect(home, true)
  console.log('Offline schema 4 to 5 upgrade, refusal, rollback and recovery with later deletions passed.')
}
