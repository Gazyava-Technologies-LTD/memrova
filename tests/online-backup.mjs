import { strict as assert } from 'node:assert'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '../dist/packages/sdk/index.js'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import {
  createBackup,
  createDeletionJournal,
  restoreBackup,
  verifyBackup,
} from '../dist/packages/backup/index.js'
import { onlineBackup } from '../dist/packages/backup/online.js'
import { migrate, connect, file } from '../dist/packages/database/index.js'
import { searchMessages } from '../dist/packages/database/messages.js'

const base = mkdtempSync(join(tmpdir(), 'memrova-online-'))
const home = join(base, 'server')
const backupDirectory = join(base, 'backups')
const journal = { path: join(base, 'deletions.mrv'), key: randomBytes(32) }
const password = randomUUID()
const options = { home, journal, backupDirectory }
const streams = ['global', 'project:a', 'project:b']
async function wait(client, expected = 'verified') {
  const until = Date.now() + 15000
  let status
  do {
    await sleep(20)
    status = await client.getBackupStatus()
  } while (status.state === 'running' && Date.now() < until)
  assert.equal(status.state, expected)
  return status
}
async function write(client, stream, token) {
  const { epoch, barrier } = await client.pull({ stream })
  const id = createHash('sha256')
    .update(stream + token)
    .digest('hex')
  const payload = {
    id,
    native_key: id,
    conversation_id: id,
    native_id: id,
    profile: 'fixture',
    seq: 1,
    source: 'fixture',
    role: 'user',
    kind: 'text',
    origin_type: 'export',
    branch: 'main',
    occurred_at: new Date().toISOString(),
    redacted_text: token,
  }
  const response = await client.push({
    stream,
    epoch,
    barrier,
    operations: [
      {
        op_id: randomUUID(),
        type: 'message.put',
        entity_id: id,
        base_rev: null,
        payload,
      },
    ],
  })
  assert.equal(response.results[0].outcome, 'applied')
}
let running
try {
  await setup(home, password)
  migrate(home, ['a', 'b'])
  mkdirSync(backupDirectory, { mode: 0o700 })
  await assert.rejects(start({ home, backupDirectory }, '127.0.0.1', 0), /journal/)
  running = await start({ home }, '127.0.0.1', 0)
  const disabled = await new Client(running.url).login(password)
  assert.equal((await disabled.getBackupStatus()).state, 'disabled')
  await assert.rejects(disabled.startBackup(), { statusCode: 409 })
  await running.app.close()
  running = await start(options, '127.0.0.1', 0)
  const anon = new Client(running.url)
  const owner = await anon.login(password)
  const grant = await anon.claim('test', (await owner.issuePairing()).code)
  const device = new Client(running.url, grant.token)
  await assert.rejects(device.getBackupStatus(), { statusCode: 403 })
  await assert.rejects(device.startBackup(), { statusCode: 403 })
  await assert.rejects(owner.request('/v1/backups', { path: home }), { statusCode: 400 })
  const daily = await wait(owner)
  assert.equal(daily.kind, 'daily')
  assert.equal(daily.latest.databases, 3)
  assert(daily.latest.created)
  const firstPath = join(backupDirectory, 'daily', daily.latest.archive)
  assert.equal(verifyBackup(firstPath, journal.key).databases.length, 3)
  assert.throws(() => createBackup(home, join(base, 'offline.mrv'), journal.key), /Storage is in use/)
  for (const stream of streams) await write(device, stream, 'BeforeCapture')
  const startTime = performance.now()
  const manual = await owner.startBackup()
  assert.equal(manual.state, 'running')
  assert.equal(manual.kind, 'manual')
  const repeat = await owner.startBackup()
  assert.equal(repeat.started_at, manual.started_at)
  await Promise.all(streams.map((stream) => write(device, stream, 'AfterCapture')))
  const during = await owner.getBackupStatus()
  assert.equal(during.state, 'running')
  const status = await wait(owner)
  assert.equal(status.kind, 'manual')
  assert(status.latest.created)
  assert(!JSON.stringify(status).includes(base))
  await assert.rejects(owner.startBackup(), { statusCode: 429 })
  const path = join(backupDirectory, status.latest.archive)
  const snapshot = verifyBackup(path, journal.key)
  assert.deepEqual(
    snapshot.databases.map((d) => d.sequence),
    [1, 1, 1],
  )
  assert(!readFileSync(path).includes('BeforeCapture'))
  const target = join(base, 'restored')
  restoreBackup(path, target, journal.key, journal.path)
  for (const stream of streams) {
    const reader = connect(file(target, stream.split(':')[1]), false, true).db
    try {
      assert.equal(searchMessages(reader, 'BeforeCapture', 10, stream).length, 1)
      assert.equal(searchMessages(reader, 'AfterCapture', 10, stream).length, 0)
    } finally {
      reader.close()
    }
    assert.equal((await device.pull({ stream })).events.length, 2)
  }
  const elapsed = Math.round(performance.now() - startTime)
  // Start all readers synchronously, then allow an HTTP writer to use each
  // WAL before awaiting the archive worker. The original boundary must hold.
  const second = onlineBackup(home, backupDirectory, journal, false)
  await Promise.all(streams.map((stream) => write(device, stream, 'NextBatch')))
  const copied = await second
  assert.deepEqual(
    verifyBackup(join(backupDirectory, copied.archive), journal.key).databases.map((d) => d.sequence),
    [2, 2, 2],
  )
  await running.app.close()
  running = await start(options, '127.0.0.1', 0)
  const other = await new Client(running.url).login(password)
  const existing = await wait(other)
  assert.equal(existing.latest.created, false)
  assert.equal(existing.latest.archive, daily.latest.archive)
  const blobs = join(home, 'blobs')
  mkdirSync(blobs, { recursive: true })
  writeFileSync(join(blobs, 'blocked'), 'unsupported')
  const files = readdirSync(backupDirectory)
  await other.startBackup()
  const failure = await wait(other, 'failed')
  assert.deepEqual(failure.latest, existing.latest)
  assert.deepEqual(readdirSync(backupDirectory), files)
  assert.equal((await other.listProjects()).length, 2)
  rmSync(blobs, { recursive: true })
  assert.equal((await other.requestSync(grant.id)).state, 'pending')
  await other.saveAppearance({
    revision: 0,
    settings: {
      theme: 'light',
      accent: 'blue',
      font: 'mono',
      density: 'compact',
      language: 'ru',
      scale: 110,
    },
  })
  const finish = await onlineBackup(home, backupDirectory, journal, false)
  const previous = await Promise.all(
    streams.map(async (stream) => (await new Client(running.url, grant.token).pull({ stream })).events),
  )
  await running.app.close()
  // Move and return with a fresh snapshot after writes. Never run two writers.
  const moved = join(base, 'moved')
  restoreBackup(join(backupDirectory, finish.archive), moved, journal.key, journal.path)
  async function launch(path) {
    const secret = randomUUID()
    await setup(path, secret)
    running = await start({ home: path }, '127.0.0.1', 0)
    const fresh = new Client(running.url)
    await assert.rejects(new Client(running.url, grant.token).pull({ stream: 'global' }), { statusCode: 401 })
    const account = await fresh.login(secret)
    assert.deepEqual(await account.getAppearance(), { revision: 0, settings: null })
    assert.equal(await account.getSyncRequest(grant.id), null)
    return new Client(
      running.url,
      (await fresh.claim('new device', (await account.issuePairing()).code)).token,
    )
  }
  const movedClient = await launch(moved)
  for (const [index, stream] of streams.entries()) {
    assert.deepEqual((await movedClient.pull({ stream })).events, previous[index])
  }
  await write(movedClient, streams[2], 'PreserveOnRollback')
  await running.app.close()
  const back = join(base, 'back.mrv'),
    backJournal = join(base, 'back-journal.mrv')
  createBackup(moved, back, journal.key)
  createDeletionJournal(moved, backJournal, journal.key)
  const rollback = join(base, 'rollback')
  restoreBackup(back, rollback, journal.key, backJournal)
  const returned = await launch(rollback)
  assert.equal(
    (await returned.search(streams[2], { query: 'PreserveOnRollback', branch: 'main' })).messages.length,
    1,
  )
  assert.equal((await returned.pull({ stream: streams[2] })).events.length, 4)
  console.log(
    'Move and rollback preserved every original revision and a write on the destination. Old grants refused.',
  )
  console.log(
    `Three live WAL snapshots, parallel writes, restore, daily reuse and failed backup isolation passed. Manual request through verified restore in ${elapsed} ms.`,
  )
} finally {
  await running?.app.close()
  rmSync(base, { recursive: true, force: true })
}
