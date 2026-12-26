import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test } from 'vitest'
import { cache } from '../apps/daemon/cache.js'
import type { HistoryMessage } from '../packages/adapters/schema.js'
import { migrate, migrateFile } from '../packages/database/index.js'
import { searchMessages } from '../packages/database/messages.js'
import { enqueue, pull, push, queueStatus, resolve, sync, type Transport } from '../packages/sync/index.js'

const project = 'recovery'
const stream = `project:${project}`
const idle = { applied: 0, pending: 0, rejected: 0, conflicts: 0 }
const sqliteFull = { errcode: 13, message: expect.stringMatching(/full/i) }
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const largeText = 'recovery '.repeat(7000)

const roots: string[] = []
const databases: DatabaseSync[] = []
afterEach(() => {
  for (const db of databases.splice(0)) if (db.isOpen) db.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memrova-sync-recovery-'))
  roots.push(root)
  const home = join(root, 'server')
  migrate(home, [project])
  return {
    server: () => track(migrateFile(home, project)),
    device: (name: string) => track(cache(join(root, name))),
  }
}

function track(db: DatabaseSync) {
  databases.push(db)
  return db
}

function link(db: DatabaseSync, device: string): Transport {
  return { pull: async (query) => pull(db, query), push: async (body) => push(db, device, body) }
}

function message(seq: number, redacted_text = `recovery item ${seq}`) {
  const payload: HistoryMessage = {
    id: hash(`message-${seq}`),
    conversation_id: hash('conversation'),
    native_id: hash('native-conversation'),
    native_key: hash(`native-message-${seq}`),
    source: 'claude-code',
    profile: 'synthetic',
    seq,
    role: 'user',
    kind: 'text',
    occurred_at: '2026-01-01T10:00:00Z',
    redacted_text,
    origin_type: 'log',
  }
  return {
    type: 'message.put' as const,
    entity_id: payload.id,
    op_id: `message-${seq}`,
    base_rev: null,
    payload,
  }
}

function decision(op_id: string, base_rev: number | null, body: string) {
  return {
    type: base_rev === null ? 'memory.create' : 'memory.update',
    entity_id: 'decision',
    op_id,
    base_rev,
    payload: {
      kind: 'decision',
      status: 'unverified',
      evidence: [{ message_id: message(1).entity_id }],
      body,
    },
  }
}

function limitGrowth(db: DatabaseSync) {
  const pages = db.prepare('PRAGMA page_count').get()!.page_count
  expect(db.prepare(`PRAGMA max_page_count=${pages}`).get()).toMatchObject({ max_page_count: pages })
}

const revisions = (db: DatabaseSync) =>
  db.prepare('SELECT * FROM sync_revisions WHERE stream=? ORDER BY server_seq').all(stream)
const receipts = (db: DatabaseSync) =>
  db.prepare('SELECT op_id,result FROM sync_receipts WHERE stream=? ORDER BY op_id').all(stream)
const outbox = (db: DatabaseSync) =>
  db.prepare('SELECT op_id,operation,state FROM outbox WHERE stream=? ORDER BY rowid').all(stream)
const cursor = (db: DatabaseSync) =>
  db.prepare('SELECT cursor FROM sync_cursors WHERE stream=?').get(stream)?.cursor
const visible = (db: DatabaseSync) =>
  searchMessages(db, 'recovery', 100, stream)
    .map((row) => row.id)
    .sort()

async function expectConvergence(server: DatabaseSync, a: DatabaseSync, b: DatabaseSync) {
  for (const [db, name] of [
    [a, 'device-a'],
    [b, 'device-b'],
  ] as const) {
    expect(await sync(db, stream, link(server, name))).toEqual(idle)
    expect(revisions(db)).toEqual(revisions(server))
    expect(visible(db)).toEqual(visible(server))
    expect(cursor(db)).toBe(pull(server, { stream }).cursor)
    expect(outbox(db)).toEqual([])
  }
}

test('T05/T06: a full server rolls back the entire batch and retries a committed batch after a lost ACK', async () => {
  const paths = fixture()
  let server = paths.server()
  let a = paths.device('a')
  let b = paths.device('b')
  await expectConvergence(server, a, b)
  const initialCursor = cursor(b)
  const first = message(1)
  const large = message(2, largeText)
  for (const operation of [first, large]) expect(enqueue(a, stream, operation)).toBe(true)
  const queued = outbox(a)
  const transport = link(server, 'device-a')
  const replies: Awaited<ReturnType<Transport['push']>>[] = []
  limitGrowth(server)
  await expect(
    sync(a, stream, {
      ...transport,
      push: async (body) => {
        expect(body.operations.map(({ op_id }) => op_id)).toEqual([first.op_id, large.op_id])
        const reply = await transport.push(body)
        replies.push(reply)
        return reply
      },
    }),
  ).rejects.toMatchObject(sqliteFull)
  expect(replies).toEqual([])
  expect(revisions(server)).toEqual([])
  expect(receipts(server)).toEqual([])
  expect(visible(server)).toEqual([])
  expect(outbox(a)).toEqual(queued)
  expect(await sync(b, stream, link(server, 'device-b'))).toEqual(idle)
  expect(cursor(b)).toBe(initialCursor)
  expect(revisions(b)).toEqual([])

  server.close()
  server = paths.server()
  expect(revisions(server)).toEqual([])
  const recovered = link(server, 'device-a')
  const lostAck = new Error('dropped committed response')
  let committedResponse: unknown
  await expect(
    sync(a, stream, {
      ...recovered,
      push: async (body) => {
        committedResponse = await recovered.push(body)
        throw lostAck
      },
    }),
  ).rejects.toBe(lostAck)
  expect(outbox(a)).toEqual(queued)
  expect(cursor(a)).toBe(initialCursor)
  const committed = revisions(server)
  const storedReceipts = receipts(server)
  expect(committed.map(({ entity_id, revision, server_seq }) => [entity_id, revision, server_seq])).toEqual([
    [first.entity_id, 1, 1],
    [large.entity_id, 1, 2],
  ])
  expect(storedReceipts.map(({ op_id }) => op_id)).toEqual([first.op_id, large.op_id])

  for (const db of [server, a, b]) db.close()
  server = paths.server()
  a = paths.device('a')
  b = paths.device('b')
  expect(outbox(a)).toEqual(queued)
  expect(cursor(b)).toBe(initialCursor)
  const retry = link(server, 'device-a')
  expect(
    await sync(a, stream, {
      ...retry,
      push: async (body) => {
        const response = await retry.push(body)
        expect(response).toEqual(committedResponse)
        return response
      },
    }),
  ).toEqual({ ...idle, applied: 2 })
  expect(await sync(b, stream, link(server, 'device-b'))).toEqual(idle)
  expect(revisions(server)).toEqual(committed)
  expect(receipts(server)).toEqual(storedReceipts)
  expect(cursor(b)).not.toBe(initialCursor)
  await expectConvergence(server, a, b)
})

test('T06: offline queues and an older cursor survive a full client during pull and converge after conflict resolution', async () => {
  const paths = fixture()
  const server = paths.server()
  let a = paths.device('a')
  let b = paths.device('b')
  const first = link(server, 'device-a')
  const second = link(server, 'device-b')
  expect(enqueue(a, stream, message(1))).toBe(true)
  expect(enqueue(a, stream, decision('create-decision', null, 'Use JSONL'))).toBe(true)
  await sync(a, stream, first)
  await sync(b, stream, second)
  const oldCursor = cursor(b)
  const oldRevisions = revisions(b)
  const oldProjection = visible(b)

  expect(enqueue(a, stream, decision('edit-a', 1, 'Use records'))).toBe(true)
  expect(enqueue(a, stream, message(2, largeText))).toBe(true)
  expect(enqueue(b, stream, decision('edit-b', 1, 'Use arrays'))).toBe(true)
  expect(enqueue(b, stream, message(3))).toBe(true)
  const queuedA = outbox(a)
  const queuedB = outbox(b)
  const disconnected = new Error('offline')
  const offline: Transport = {
    pull: async () => {
      throw disconnected
    },
    push: async () => {
      throw disconnected
    },
  }
  await expect(sync(a, stream, offline)).rejects.toBe(disconnected)
  await expect(sync(b, stream, offline)).rejects.toBe(disconnected)
  a.close()
  b.close()
  a = paths.device('a')
  b = paths.device('b')
  expect(outbox(a)).toEqual(queuedA)
  expect(outbox(b)).toEqual(queuedB)
  expect(await sync(a, stream, first)).toEqual({ ...idle, applied: 2 })

  limitGrowth(b)
  await expect(
    sync(b, stream, {
      pull: async (query) => {
        expect(query.cursor).toBe(oldCursor)
        const page = pull(server, query)
        expect(page.events.map(({ entity_id }) => entity_id)).toEqual(['decision', message(2).entity_id])
        return page
      },
      push: async () => {
        throw new Error('push before pull was durable')
      },
    }),
  ).rejects.toMatchObject(sqliteFull)
  expect(cursor(b)).toBe(oldCursor)
  expect(revisions(b)).toEqual(oldRevisions)
  expect(outbox(b)).toEqual(queuedB)
  expect(visible(b)).toEqual([...oldProjection, message(3).entity_id].sort())
  expect(receipts(server).map(({ op_id }) => op_id)).not.toContain('edit-b')

  b.close()
  b = paths.device('b')
  expect(cursor(b)).toBe(oldCursor)
  expect(outbox(b)).toEqual(queuedB)
  expect(queueStatus(b, stream)).toEqual({ pending: 2, rejected: 0, conflicts: 0 })
  expect(await sync(b, stream, second)).toEqual({ ...idle, applied: 1, conflicts: 1 })
  expect(await sync(a, stream, first)).toEqual({ ...idle, conflicts: 1 })
  expect(cursor(b)).not.toBe(oldCursor)
  const conflict = server.prepare('SELECT * FROM sync_conflicts WHERE stream=?').get(stream)!
  expect(conflict).toMatchObject({ current_rev: 2, variant_rev: 3, resolved_rev: null })
  const alternatives = revisions(server).filter(
    ({ entity_id, revision }) => entity_id === 'decision' && revision !== 1,
  )
  expect(alternatives.map(({ payload }) => JSON.parse(String(payload)).body)).toEqual([
    'Use records',
    'Use arrays',
  ])
  for (const db of [a, b]) expect(revisions(db)).toEqual(revisions(server))

  const chosen = decision('resolve-decision', 2, 'Use records')
  expect(
    resolve(server, stream, String(conflict.conflict_id), {
      op_id: chosen.op_id,
      base_rev: chosen.base_rev,
      payload: chosen.payload,
    }),
  ).toMatchObject({ outcome: 'applied', revision: 4 })
  const resolved = revisions(server)
  const storedReceipts = receipts(server)
  await expectConvergence(server, a, b)
  await expectConvergence(server, a, b)
  expect(revisions(server)).toEqual(resolved)
  expect(receipts(server)).toEqual(storedReceipts)
  expect(visible(server)).toEqual([1, 2, 3].map((seq) => message(seq).entity_id).sort())
})

test('T06: a rewound cursor replays matching revisions and rejects inconsistent events without advancing', async () => {
  const paths = fixture()
  const server = paths.server()
  const a = paths.device('a')
  let b = paths.device('b')
  const first = link(server, 'device-a')
  const second = link(server, 'device-b')
  expect(enqueue(a, stream, message(1))).toBe(true)
  await sync(a, stream, first)
  await sync(b, stream, second)
  const oldCursor = String(cursor(b))
  for (const seq of [2, 3]) expect(enqueue(a, stream, message(seq))).toBe(true)
  await sync(a, stream, first)
  await sync(b, stream, second)
  const caughtUp = revisions(b)
  const currentCursor = cursor(b)
  expect(currentCursor).not.toBe(oldCursor)
  expect(enqueue(b, stream, message(4))).toBe(true)
  const queued = outbox(b)
  b.prepare('UPDATE sync_cursors SET cursor=? WHERE stream=?').run(oldCursor, stream)
  b.close()
  b = paths.device('b')

  await expect(
    sync(b, stream, {
      pull: async (query) => {
        expect(query.cursor).toBe(oldCursor)
        const page = pull(server, query)
        expect(page.events).toHaveLength(2)
        const replayed = page.events[1]
        if (replayed.kind !== 'message') throw new Error('expected a message revision')
        return {
          ...page,
          events: [
            page.events[0],
            {
              ...replayed,
              payload: { ...replayed.payload, redacted_text: 'recovery altered event' },
            },
          ],
        }
      },
      push: async () => {
        throw new Error('push after invalid replay')
      },
    }),
  ).rejects.toMatchObject({ code: 'revision_mismatch' })
  expect(cursor(b)).toBe(oldCursor)
  expect(revisions(b)).toEqual(caughtUp)
  expect(outbox(b)).toEqual(queued)

  expect(await sync(b, stream, second)).toEqual({ ...idle, applied: 1 })
  expect(await sync(a, stream, first)).toEqual(idle)
  expect(revisions(server)).toHaveLength(4)
  expect(receipts(server)).toHaveLength(4)
  await expectConvergence(server, a, b)
})
