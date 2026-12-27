import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { backup, DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { cache } from '../dist/apps/daemon/cache.js'
import { setup } from '../dist/apps/server/auth.js'
import { createServer, start } from '../dist/apps/server/index.js'
import { createBackup, restoreBackup } from '../dist/packages/backup/index.js'
import { loadJournal } from '../dist/packages/backup/server.js'
import { connect, file, migrate } from '../dist/packages/database/index.js'
import { searchMessages } from '../dist/packages/database/messages.js'
import { Client } from '../dist/packages/sdk/index.js'
import { memoryGraph } from '../dist/packages/search/index.js'
import { enqueue, queueStatus, sync } from '../dist/packages/sync/index.js'

const project = 'recovery'
const stream = `project:${project}`
const memoryId = 'cited-decision'
const marker = 'albatross'
const idle = { applied: 0, pending: 0, rejected: 0, conflicts: 0 }
const pending = { pending: 2, rejected: 0, conflicts: 0 }
const prefix = 'memrova-crash: '
const hash = (value) => createHash('sha256').update(value).digest('hex')

function message(number, redacted_text) {
  const id = hash(`entity ${number}`)
  return {
    type: 'message.put',
    op_id: `upload-${number}`,
    entity_id: id,
    base_rev: null,
    payload: {
      id,
      conversation_id: hash('synthetic conversation'),
      native_id: hash('synthetic native conversation'),
      native_key: hash(`synthetic native message ${number}`),
      source: 'codex',
      profile: 'crash-fixture',
      seq: number,
      role: 'user',
      kind: 'text',
      occurred_at: '2026-01-01T10:00:00Z',
      redacted_text,
      branch: 'main',
      origin_type: 'log',
    },
  }
}

const removed = message(1, `${marker} original source`)
const retained = message(2, 'independent fixture source ' + 'payload '.repeat(6500))
const offline = message(3, 'independent offline queue entry')
const originalBatch = [removed, retained]
const deletedIds = [memoryId, removed.entity_id]

function decision(entity_id) {
  return {
    type: 'memory.create',
    op_id: `create-${entity_id}`,
    entity_id,
    base_rev: null,
    payload: {
      kind: 'decision',
      status: 'unverified',
      body: `${marker} decision ${entity_id}`,
      evidence: [{ message_id: removed.entity_id }],
      branch: 'main',
    },
  }
}

function revisions(db) {
  return db.prepare('SELECT * FROM sync_revisions WHERE stream=? ORDER BY server_seq').all(stream)
}

function receipts(db) {
  return db.prepare('SELECT op_id,result FROM sync_receipts WHERE stream=? ORDER BY op_id').all(stream)
}

function outbox(db) {
  return db.prepare('SELECT op_id,operation,state FROM outbox WHERE stream=? ORDER BY rowid').all(stream)
}

function checkpoint(db) {
  return db.prepare('SELECT epoch,cursor,barrier FROM sync_cursors WHERE stream=?').get(stream)
}

function tombstones(db) {
  return db
    .prepare('SELECT entity_id FROM sync_tombstones WHERE stream=? ORDER BY entity_id')
    .all(stream)
    .map(({ entity_id }) => entity_id)
}

function find(db, term) {
  return searchMessages(db, term, 10, stream).map(({ id }) => id)
}

function integrity(db) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
}

function durability(db) {
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 2)
}

function signalPoint(name, fields) {
  // Synchronous pipe output reaches the parent before the child blocks in SQLite.
  writeSync(1, prefix + JSON.stringify({ name, ...fields }) + '\n')
}

function pause(name, fields) {
  signalPoint(name, fields)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  throw new Error('Crash checkpoint resumed')
}

function wrapCommit(home, point) {
  const exec = DatabaseSync.prototype.exec
  const projectPath = file(home, project)
  const walPath = projectPath + '-wal'
  let constrained = false
  let startingWalSize = 0
  DatabaseSync.prototype.exec = function (sql) {
    if (this.location() !== projectPath) return exec.call(this, sql)
    if (point === 'before-push-commit' && sql === 'BEGIN IMMEDIATE') {
      if (!constrained) {
        // Force this small fixture to spill uncommitted pages into the WAL.
        exec.call(this, 'PRAGMA cache_size=8; PRAGMA cache_spill=ON')
        constrained = true
      }
      startingWalSize = statSync(walPath, { throwIfNoEntry: false })?.size ?? 0
    }
    if (sql !== 'COMMIT') return exec.call(this, sql)
    // Observe the actual connection used by the production transaction. The hook
    // is installed only in the crash fixture and never calls ROLLBACK or close.
    if (point === 'before-push-commit' && receipts(this).length === originalBatch.length) {
      durability(this)
      assert.ok(
        statSync(walPath).size > Math.max(32, startingWalSize),
        'Expected new uncommitted WAL frames on disk',
      )
      pause(point, {
        inTransaction: this.isTransaction,
        revisions: revisions(this).length,
        receipts: receipts(this).length,
      })
    }
    const result = exec.call(this, sql)
    if (point === 'after-push-commit' && receipts(this).length === originalBatch.length) {
      durability(this)
      pause(point, {
        inTransaction: this.isTransaction,
        revisions: revisions(this).length,
        receipts: receipts(this).length,
      })
    }
    if (point === 'after-delete-commit' && tombstones(this).includes(removed.entity_id)) {
      pause(point, { inTransaction: this.isTransaction, tombstones: tombstones(this) })
    }
    return result
  }
}

function observePull(db, point) {
  durability(db)
  db.function('crash_fixture_pause', (cursor, revisionCount, deleted, queued, visible) => {
    pause(point, { inTransaction: db.isTransaction, cursor, revisionCount, deleted, queued, visible })
  })
  const count = (table) => `(SELECT count(*) FROM ${table} WHERE stream=new.stream)`
  // At this point all events of the page have executed on the local connection.
  // A TEMP trigger keeps the injection off disk and off the restarted client.
  db.exec(`CREATE TEMP TRIGGER crash_before_cursor BEFORE INSERT ON sync_cursors
    WHEN new.stream='${stream}' AND ${point === 'applying-pull' ? `${count('sync_revisions')}=2` : `${count('sync_tombstones')}=2`}
    BEGIN SELECT crash_fixture_pause(new.cursor, ${count('sync_revisions')}, ${count('sync_tombstones')},
      ${count('outbox')}, (SELECT count(*) FROM messages_fts f JOIN messages m ON m.rowid=f.rowid
        WHERE m.stream=new.stream AND messages_fts MATCH '${marker}')); END`)
}

async function childMain(configPath) {
  const root = dirname(realpathSync(configPath))
  assert.equal(dirname(root), realpathSync(tmpdir()))
  assert.match(basename(root), /^memrova-crash-[A-Za-z0-9]+$/)
  const { mode, site, url, token, key, point } = JSON.parse(readFileSync(configPath, 'utf8'))
  if (mode === 'server') {
    assert.ok(['server', 'restored'].includes(site))
    assert.ok([undefined, 'before-push-commit', 'after-push-commit', 'after-delete-commit'].includes(point))
    const home = join(root, site)
    if (point) wrapCommit(home, point)
    const fixture = await start(
      { home, ...(key && { journal: { path: join(root, 'deletions.mrv'), key: Buffer.from(key, 'hex') } }) },
      '127.0.0.1',
      0,
    )
    process.once('SIGTERM', () => {
      fixture.app.close().then(
        () => process.exit(0),
        (error) => {
          console.error(error)
          process.exit(1)
        },
      )
    })
    signalPoint('ready', { url: fixture.url })
    return
  }
  assert.equal(mode, 'device')
  assert.ok(['applying-pull', 'applying-deletions'].includes(point))
  assert.match(url, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
  const db = cache(join(root, 'device-b'))
  try {
    observePull(db, point)
    await sync(db, stream, new Client(url, token))
    assert.fail(`Expected ${point} during synchronization`)
  } finally {
    db.close()
  }
}

async function until(promise, message, ms = 10000) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function expectCrash(worker) {
  assert.equal(worker.child.kill('SIGKILL'), true)
  assert.deepEqual(await until(worker.exit, 'Child did not exit after SIGKILL'), [null, 'SIGKILL'])
}

async function stopServer(worker) {
  assert.equal(worker.child.kill('SIGTERM'), true)
  assert.deepEqual(await until(worker.exit, 'Server did not stop'), [0, null])
}

async function pair(url, password, name) {
  const anonymous = new Client(url)
  const owner = await anonymous.login(password)
  return (await anonymous.claim(name, (await owner.issuePairing()).code)).token
}

function rejectNetwork(error) {
  assert.ok(error instanceof TypeError, `Expected a failed fetch before ACK, received ${error}`)
  assert.ok(
    ['UND_ERR_SOCKET', 'ECONNRESET'].includes(error.cause?.code),
    `Unexpected network failure ${error.cause}`,
  )
}

async function run() {
  assert.equal(process.platform, 'linux', 'The process interruption test requires Linux')
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'memrova-crash-'))
  const home = join(root, 'server')
  const aHome = join(root, 'device-a')
  const bHome = join(root, 'device-b')
  const restored = join(root, 'restored')
  const journal = join(root, 'deletions.mrv')
  const archive = join(root, 'pre-deletion.mrv')
  const password = randomUUID()
  const restoredPassword = randomUUID()
  const key = randomBytes(32)
  const children = []
  const handles = []

  function child(config) {
    const path = join(root, `worker-${children.length}.json`)
    writeFileSync(path, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', path], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exit = once(child, 'exit')
    // A worker can fail before the caller starts awaiting its first event.
    void exit.catch(() => undefined)
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (data) => {
      stderr = (stderr + data).slice(-6000)
    })
    const events = new EventEmitter()
    const seen = new Map()
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith(prefix)) return
      const item = JSON.parse(line.slice(prefix.length))
      seen.set(item.name, item)
      events.emit(item.name, item)
    })
    const result = {
      child,
      exit,
      async at(name) {
        if (seen.has(name)) return seen.get(name)
        const waiting = new AbortController()
        try {
          return await until(
            Promise.race([
              once(events, name, { signal: waiting.signal }).then(([event]) => event),
              exit.then(([code, signal]) => {
                throw new Error(`Worker exited at ${code ?? signal} before ${name}\n${stderr}`)
              }),
            ]),
            `Timed out waiting for ${name}`,
          )
        } finally {
          waiting.abort()
        }
      },
    }
    children.push(result)
    return result
  }

  async function server(point, site = 'server') {
    const worker = child({
      mode: 'server',
      site,
      point,
      ...(site === 'server' && { key: key.toString('hex') }),
    })
    const { url } = await worker.at('ready')
    assert.match(url, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
    return { ...worker, url }
  }

  function deviceCache(path) {
    const db = cache(path)
    handles.push(db)
    return db
  }

  function inspectServer(action, site = home) {
    const db = connect(file(site, project), false, true).db
    try {
      integrity(db)
      return action(db)
    } finally {
      db.close()
    }
  }

  function recoverWriterLock() {
    // Only the harness owns this directory. The caller has already reaped the
    // crashed writer, so the documented manual recovery step is safe here.
    assert.throws(() => createServer({ home }), /previous writer stopped without closing/)
    rmdirSync(join(home, '.memrova-writer'))
  }

  function assertConvergence(a, b) {
    inspectServer((db) => {
      for (const local of [a, b]) {
        integrity(local)
        assert.deepEqual(revisions(local), revisions(db))
        assert.deepEqual(tombstones(local), tombstones(db))
        assert.deepEqual(outbox(local), [])
      }
      assert.deepEqual(checkpoint(a), checkpoint(b))
    })
  }

  async function assertPurged(client, device, site) {
    const search = await client.search(stream, { branch: 'main', query: marker })
    assert.deepEqual(search.messages, [])
    assert.deepEqual(search.memories.hits, [])
    const context = await client.getContext(stream, { branch: 'main', query: marker })
    assert.ok(!context.text.includes(marker))
    assert.deepEqual(find(device, marker), [])
    assert.deepEqual(tombstones(device), [...deletedIds].sort())
    assert.deepEqual(outbox(device), [])
    assert.equal(enqueue(device, stream, removed), false)
    inspectServer((db) => {
      assert.deepEqual(find(db, marker), [])
      assert.deepEqual(find(db, 'fixture source'), [retained.entity_id])
      assert.equal(memoryGraph(db, stream, memoryId, { branch: 'main' }), undefined)
      assert.deepEqual(revisions(device), revisions(db))
    }, site)
  }

  try {
    await setup(home, password)
    migrate(home, [project])
    let serving = await server()
    const tokenA = await pair(serving.url, password, 'Fixture A')
    const tokenB = await pair(serving.url, password, 'Fixture B')
    let a = deviceCache(aHome)
    let b = deviceCache(bHome)
    assert.deepEqual(await sync(a, stream, new Client(serving.url, tokenA)), idle)
    assert.deepEqual(await sync(b, stream, new Client(serving.url, tokenB)), idle)
    const initial = checkpoint(b)
    await stopServer(serving)
    for (const operation of originalBatch) assert.equal(enqueue(a, stream, operation), true)
    const queued = outbox(a)

    for (const point of ['before-push-commit', 'after-push-commit']) {
      serving = await server(point)
      const client = new Client(serving.url, tokenA)
      let ack = false
      const result = sync(a, stream, {
        pull: (query) => client.pull(query),
        push: async (body) => {
          assert.deepEqual(body.operations, originalBatch)
          const response = await client.push(body)
          ack = true
          return response
        },
      }).then(
        () => null,
        (error) => error,
      )
      const event = await serving.at(point)
      const before = point === 'before-push-commit'
      assert.deepEqual(event, { name: point, inTransaction: before, revisions: 2, receipts: 2 })
      assert.equal(ack, false)
      inspectServer((db) => {
        assert.equal(revisions(db).length, before ? 0 : 2)
        assert.equal(receipts(db).length, before ? 0 : 2)
      })
      await expectCrash(serving)
      rejectNetwork(await result)
      assert.equal(ack, false)
      a.close()
      a = deviceCache(aHome)
      integrity(a)
      assert.deepEqual(outbox(a), queued)
      assert.deepEqual(checkpoint(a), initial)
      inspectServer((db) => {
        assert.equal(revisions(db).length, before ? 0 : 2)
        assert.equal(receipts(db).length, before ? 0 : 2)
        assert.deepEqual(find(db, marker), before ? [] : [removed.entity_id])
      })
      recoverWriterLock()
    }

    serving = await server()
    const liveA = new Client(serving.url, tokenA)
    const liveB = new Client(serving.url, tokenB)
    const committed = inspectServer((db) => ({ revisions: revisions(db), receipts: receipts(db) }))
    const recordedResults = committed.receipts.map(({ result }) => JSON.parse(result))
    let sent
    assert.deepEqual(
      await sync(a, stream, {
        pull: (query) => liveA.pull(query),
        push: async (body) => {
          sent = body
          assert.deepEqual(body.operations, originalBatch)
          const response = await liveA.push(body)
          assert.deepEqual(response.results, recordedResults)
          return response
        },
      }),
      { ...idle, applied: 2 },
    )
    assert.ok(sent)
    assert.deepEqual((await liveA.push(sent)).results, recordedResults)
    inspectServer((db) => {
      assert.deepEqual(revisions(db), committed.revisions)
      assert.deepEqual(receipts(db), committed.receipts)
    })
    console.log('T05 push: pre-commit rollback and post-commit receipt replay after SIGKILL')

    assert.equal(enqueue(b, stream, offline), true)
    const offlineQueue = outbox(b)
    b.close()
    const pulling = child({ mode: 'device', point: 'applying-pull', url: serving.url, token: tokenB })
    const applying = await pulling.at('applying-pull')
    assert.deepEqual(applying, {
      name: 'applying-pull',
      inTransaction: true,
      cursor: (await liveA.pull({ stream })).cursor,
      revisionCount: 2,
      deleted: 0,
      queued: 1,
      visible: 1,
    })
    await expectCrash(pulling)
    b = deviceCache(bHome)
    integrity(b)
    assert.deepEqual(checkpoint(b), initial)
    assert.deepEqual(revisions(b), [])
    assert.deepEqual(outbox(b), offlineQueue)
    assert.deepEqual(find(b, marker), [])
    assert.deepEqual(find(b, 'offline'), [offline.entity_id])
    assert.deepEqual(await sync(b, stream, liveB), { ...idle, applied: 1 })
    assert.deepEqual(await sync(a, stream, liveA), idle)
    assertConvergence(a, b)
    const caughtUp = checkpoint(b)
    b.prepare('UPDATE sync_cursors SET cursor=? WHERE stream=?').run(initial.cursor, stream)
    assert.deepEqual(await sync(b, stream, liveB), idle)
    assert.deepEqual(checkpoint(b), caughtUp)
    assertConvergence(a, b)
    console.log(
      'T05/T06 pull: cursor, projection and offline queue survived SIGKILL and duplicate event replay',
    )

    assert.equal(enqueue(a, stream, decision(memoryId)), true)
    assert.deepEqual(await sync(a, stream, liveA), { ...idle, applied: 1 })
    assert.deepEqual(await sync(b, stream, liveB), idle)
    const stale = checkpoint(b)
    assert.equal(
      enqueue(b, stream, {
        ...removed,
        op_id: 'offline-edit',
        base_rev: 1,
        payload: { ...removed.payload, redacted_text: `${marker} offline replacement` },
      }),
      true,
    )
    assert.equal(enqueue(b, stream, decision('offline-derivative')), true)
    const staleQueue = outbox(b)
    const oldCache = join(root, 'old-cache')
    mkdirSync(oldCache, { mode: 0o700 })
    await backup(b, join(oldCache, 'cache.db'))
    b.close()
    inspectServer((db) => assert.ok(memoryGraph(db, stream, memoryId, { branch: 'main' })))
    const beforeDeletion = await liveA.search(stream, { branch: 'main', query: marker })
    assert.deepEqual(
      beforeDeletion.messages.map(({ id }) => id),
      [removed.entity_id],
    )
    assert.deepEqual(
      beforeDeletion.memories.hits.map(({ entity_id }) => entity_id),
      [memoryId],
    )
    assert.ok((await liveA.getContext(stream, { branch: 'main', query: marker })).text.includes(marker))
    await stopServer(serving)
    createBackup(home, archive, key)

    serving = await server('after-delete-commit')
    const owner = await new Client(serving.url).login(password)
    const target = { stream, entity_id: removed.entity_id }
    const preview = await owner.request('/v1/deletions/preview', target)
    assert.deepEqual(preview.ids, deletedIds)
    const priorJournal = readFileSync(journal)
    const deletion = owner
      .request('/v1/deletions/confirm', { ...target, password, confirmation: preview.confirmation })
      .then(
        () => null,
        (error) => error,
      )
    assert.deepEqual(await serving.at('after-delete-commit'), {
      name: 'after-delete-commit',
      inTransaction: false,
      tombstones: [...deletedIds].sort(),
    })
    await expectCrash(serving)
    rejectNetwork(await deletion)
    assert.deepEqual(readFileSync(journal), priorJournal)
    inspectServer((db) => assert.deepEqual(tombstones(db), [...deletedIds].sort()))
    recoverWriterLock()
    serving = await server()
    const repaired = loadJournal(journal, key)
    assert.deepEqual(repaired.streams.find((entry) => entry.project === project).ids, deletedIds)
    const currentB = new Client(serving.url, tokenB)
    await assert.rejects(
      currentB.push({
        stream,
        epoch: stale.epoch,
        barrier: stale.barrier,
        operations: staleQueue.map(({ operation }) => JSON.parse(operation)),
      }),
      { code: 'pull_deletions_first' },
    )

    const deleting = child({ mode: 'device', point: 'applying-deletions', url: serving.url, token: tokenB })
    const stage = await deleting.at('applying-deletions')
    const tombstonePage = await currentB.pull({ stream, epoch: stale.epoch, cursor: stale.cursor })
    assert.deepEqual(
      tombstonePage.events.map(({ entity_id }) => entity_id),
      deletedIds,
    )
    assert.deepEqual(stage, {
      name: 'applying-deletions',
      inTransaction: true,
      cursor: tombstonePage.cursor,
      revisionCount: 2,
      deleted: 2,
      queued: 0,
      visible: 0,
    })
    await expectCrash(deleting)
    b = deviceCache(bHome)
    integrity(b)
    assert.deepEqual(checkpoint(b), stale)
    assert.deepEqual(outbox(b), staleQueue)
    assert.deepEqual(queueStatus(b, stream), pending)
    assert.deepEqual(tombstones(b), [])
    assert.deepEqual(find(b, marker), [removed.entity_id])
    assert.deepEqual(await sync(b, stream, currentB), idle)
    assert.deepEqual(await sync(a, stream, new Client(serving.url, tokenA)), idle)
    assertConvergence(a, b)
    await assertPurged(currentB, b, home)
    await stopServer(serving)

    assert.throws(() => restoreBackup(archive, restored, key, join(root, 'missing.mrv')), { code: 'ENOENT' })
    assert.equal(existsSync(restored), false)
    assert.equal(restoreBackup(archive, restored, key, journal).ownerSetupRequired, true)
    await setup(restored, restoredPassword)
    serving = await server(undefined, 'restored')
    const restoredToken = await pair(serving.url, restoredPassword, 'Re-enrolled fixture B')
    const restoredB = new Client(serving.url, restoredToken)
    await assert.rejects(new Client(serving.url, tokenB).pull({ stream }), { code: 'unauthorized' })
    const lagging = deviceCache(oldCache)
    assert.deepEqual(checkpoint(lagging), stale)
    assert.deepEqual(outbox(lagging), staleQueue)
    assert.deepEqual(await sync(lagging, stream, restoredB), idle)
    assert.notEqual(checkpoint(lagging).epoch, stale.epoch)
    await assertPurged(restoredB, lagging, restored)
    await stopServer(serving)
    console.log(
      'T07 deletion: recovered the journal after SIGKILL, rolled back interrupted tombstone application, and restored a pre-deletion snapshot',
    )
  } finally {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.allSettled(children.map(({ exit }) => exit))
    for (const db of handles) if (db.isOpen) db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--child') await childMain(process.argv[3])
else await run()
