import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { onlineBackup } from '../dist/packages/backup/online.js'
import { acquireWriter } from '../dist/packages/backup/lock.js'
import { connect, file, migrate } from '../dist/packages/database/index.js'
import { applyOwner, deleteEntity } from '../dist/packages/sync/index.js'

const cli = resolve('dist/apps/cli/index.js')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-attachment-')))
const home = join(root, 'server')
const directory = join(root, 'snapshots')
const journal = join(root, 'journal')
const portable = join(root, 'portable')
const key = randomBytes(32)
const keyFile = join(root, 'recovery.key')
const project = 'notes'
const stream = 'project:' + project
const digest = (value) => createHash('sha256').update(value).digest('hex')
const path = join(root, 'review.txt')
const marker = 'Synthetic attachment. Проверка переноса.\n'
const message = digest('purge')

function run(args, success = true, executable = cli) {
  const result = spawnSync(process.execPath, [executable, '--home', home, '--json', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  assert(!result.stdout.includes(marker.trim()) && !result.stderr.includes(marker.trim()))
  if (!success) {
    assert([1, 2].includes(result.status), result.stdout)
    return
  }
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

function seed() {
  const { db } = connect(file(home, project))
  try {
    for (const [seq, label] of ['retain', 'purge'].entries()) {
      const id = digest(label)
      const result = applyOwner(db, stream, {
        type: 'message.put',
        entity_id: id,
        op_id: label,
        base_rev: null,
        payload: {
          id,
          conversation_id: digest('session'),
          native_key: id,
          native_id: id,
          source: 'codex',
          profile: 'fixture',
          branch: 'main',
          seq: seq + 1,
          role: 'user',
          kind: 'text',
          origin_type: 'log',
          occurred_at: new Date().toISOString(),
          redacted_text: label,
        },
      })
      assert.equal(result.outcome, 'applied')
    }
  } finally {
    db.close()
  }
}

try {
  mkdirSync(directory, { mode: 0o700 })
  writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 })
  migrate(home, [project])
  seed()
  const attach = [
    'attachment',
    'add',
    '--project',
    project,
    '--branch',
    'main',
    '--root',
    root,
    '--path',
    path,
    '--message',
  ]
  writeFileSync(path, marker)
  run([...attach, message], false)
  assert.equal(run(['status']).databases[1].version, 4)
  const before = join(root, 'before.mrv')
  const sealed = ['--key-file', keyFile]
  run(['backup', 'create', '--path', before, ...sealed])
  assert.equal(run([...attach, message, '--consent']).added, true)
  assert.equal(run([...attach, message, '--consent']).added, false)
  writeFileSync(path, 'Retained text')
  assert.equal(run([...attach, digest('retain'), '--consent']).added, true)
  const release = acquireWriter(home)
  let archive
  try {
    run([...attach, message, '--consent'], false)
    const snapshot = await onlineBackup(home, directory, { path: join(root, 'at-capture'), key }, false)
    archive = join(directory, snapshot.archive)
  } finally {
    release()
  }
  assert(!readFileSync(archive).includes(Buffer.from(marker)))
  assert.deepEqual(
    run(['backup', 'verify', '--path', archive, ...sealed]).databases.map((d) => d.schema),
    [4, 5],
  )
  const bundle = ['export', '--target', portable]
  run(bundle, false)
  assert(!existsSync(portable))
  assert.equal(run([...bundle, '--include-attachments']).version, 2)
  const { db } = connect(file(home, project))
  try {
    assert.deepEqual(deleteEntity(db, stream, message).entity_ids, [message])
  } finally {
    db.close()
  }
  run(['backup', 'journal', '--path', journal, ...sealed])
  for (const kind of ['portable', 'snapshot']) {
    const target = join(root, 'after-' + kind)
    const args = ['--target', target, '--journal', journal, ...sealed]
    if (kind === 'portable') {
      const restore = ['data', 'import', '--path', portable, ...args]
      run(restore, false)
      assert(!existsSync(target))
      run([...restore, '--include-attachments'])
    } else run(['restore', '--path', archive, ...args])
    const restored = connect(file(target, project), false, true).db
    try {
      const rows = restored.prepare('SELECT message_id,content FROM attachments').all()
      assert.equal(rows.length, 1)
      assert.equal(rows[0].message_id, digest('retain'))
      assert.equal(Buffer.from(rows[0].content).toString(), 'Retained text')
    } finally {
      restored.close()
    }
    assert(!readFileSync(file(target, project)).includes(Buffer.from(marker)))
  }
  if (process.argv[2]) {
    const previous = resolve(process.argv[2])
    assert.notEqual(previous, cli)
    const hash = digest(readFileSync(file(home, project)))
    run(['migrate'], false, previous)
    assert.equal(digest(readFileSync(file(home, project))), hash)
    run(['backup', 'verify', '--path', archive, ...sealed], false, previous)
    const target = join(root, 'pre-upgrade')
    run(['restore', '--path', before, '--target', target, '--journal', journal, ...sealed], true, previous)
    const old = connect(file(target, project), false, true).db
    try {
      assert.equal(old.prepare('PRAGMA user_version').get().user_version, 4)
      assert.equal(old.prepare('SELECT count(*) n FROM messages WHERE id=?').get(message).n, 0)
    } finally {
      old.close()
    }
    console.log('Older CLI refused schema 5 and recovered the pre-upgrade snapshot with later deletions.')
  }
  console.log(
    'CLI consent, live mixed-schema snapshot, portable transfer and later attachment erasure passed.',
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}
