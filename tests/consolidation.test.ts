import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import {
  applyDevice,
  applyOwner,
  deleteEntity,
  deletionJournal,
  initializeCache,
  pull,
  push,
  reconcileRestore,
  sync,
} from '../packages/sync/index.js'
import { getMemory, prepareContext, searchMemories, indexPending } from '../packages/memory/index.js'
import { head } from '../packages/sync/store.js'

const stream = 'project:demo'
const branch = 'feat'
const body = 'Use JSONL for export'
const a = 'a'.repeat(64),
  b = 'b'.repeat(64)
const dbs: DatabaseSync[] = []
function database() {
  const db = new DatabaseSync(':memory:')
  dbs.push(db)
  initializeCache(db)
  return db
}
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
})
function source(db: DatabaseSync, id: string, text = body, scope = branch, base_rev: number | null = null) {
  const payload = {
    id,
    conversation_id: id,
    native_id: id,
    native_key: id,
    source: 'generic',
    profile: 'work',
    role: 'user',
    kind: 'text',
    seq: 1,
    redacted_text: text,
    branch: scope,
    occurred_at: '2026-01-01T00:00:00Z',
    origin_type: 'log',
  }
  expect(
    applyOwner(db, stream, { entity_id: id, op_id: randomUUID(), base_rev, type: 'message.put', payload })
      .outcome,
  ).toBe('applied')
}
function create(entity_id: string, message_id: string, extra = {}) {
  return {
    entity_id,
    op_id: randomUUID(),
    base_rev: null,
    type: 'memory.create',
    payload: { kind: 'fact', branch, status: 'unverified', body, evidence: [{ message_id }], ...extra },
  }
}
function seed(db: DatabaseSync) {
  source(db, a)
  source(db, b)
  expect(applyDevice(db, stream, create('canonical', a), 'A').revision).toBe(1)
  const other = create('new-id', b)
  const receipt = applyDevice(db, stream, other, 'B')
  expect(receipt).toMatchObject({ outcome: 'applied', canonical_id: 'canonical', revision: 2 })
  expect(applyDevice(db, stream, other, 'B')).toEqual(receipt)
  for (const id of ['canonical', 'other', 'another']) {
    expect(applyDevice(db, stream, create(id, b), 'B')).toMatchObject({ outcome: 'duplicate', revision: 2 })
  }
  expect(searchMemories(db, stream, { branch }).hits).toHaveLength(1)
  expect(getMemory(db, stream, 'canonical', { branch })?.payload.evidence).toEqual([
    { message_id: a },
    { message_id: b },
  ])
}
it('T07/T14: keeps one independently supported fact after deletion across two caches and restore', async () => {
  const server = database(),
    copy = database(),
    clients = [database(), database()]
  seed(server)
  seed(copy)
  const reconcile = (cache: DatabaseSync) =>
    sync(cache, stream, { pull: async (q) => pull(server, q), push: async (p) => push(server, 'A', p) })
  for (const cache of clients) {
    await reconcile(cache)
    expect(indexPending(cache, stream, { branch })).toBe(1)
  }
  expect(deleteEntity(server, stream, a)).toMatchObject({ entity_ids: [a], rebuilt: ['canonical'] })
  reconcileRestore(copy, stream, deletionJournal(server, stream))
  for (const cache of clients) {
    await reconcile(cache)
    await reconcile(cache)
  }
  for (const db of [server, copy, ...clients]) {
    const packet = prepareContext(db, stream, { branch })
    expect(packet.text).toContain(body)
    expect(packet.text).toContain(b)
    expect(packet.text).not.toContain(a)
    expect(head(db, stream, 'canonical')).toMatchObject({
      revision: 3,
      parent_rev: null,
      payload: { evidence: [{ message_id: b }] },
    })
    expect(db.prepare('SELECT * FROM sync_sources').all()).toHaveLength(1)
    expect(db.prepare('SELECT * FROM memory_vectors').all()).toHaveLength(0)
    expect(JSON.stringify(db.prepare('SELECT * FROM sync_revisions').all())).not.toContain(a)
  }
  expect(deleteEntity(server, stream, b).deleted).toBe(2)
  reconcileRestore(copy, stream, deletionJournal(server, stream))
  for (const cache of clients) await reconcile(cache)
  for (const db of [server, copy, ...clients])
    expect(prepareContext(db, stream, { branch }).text).not.toContain(body)
})
it('never merges into a lock or across branches, and never derives authority from a quote', () => {
  const db = database()
  source(db, a)
  source(db, b, body, 'other')
  applyOwner(db, stream, create('locked', a, { locked: true }))
  expect(applyDevice(db, stream, create('locked', b), 'B').code).toBe('locked')
  expect(applyDevice(db, stream, create('one', a), 'A').outcome).toBe('applied')
  expect(applyDevice(db, stream, create('two', b, { branch: 'other' }), 'B').outcome).toBe('applied')
  expect(getMemory(db, stream, 'one', { branch })?.revision).toBe(1)
  expect(getMemory(db, stream, 'two', { branch: 'other' })?.revision).toBe(1)
  expect(getMemory(db, stream, 'locked', { branch })?.payload.locked).toBe(true)
})
it.each(['stale', 'paraphrase', 'conflict', 'locked', 'scope'])(
  'fails closed without independent evidence (%s)',
  (reason) => {
    const db = database()
    source(db, a)
    source(db, b, reason === 'paraphrase' ? 'A different claim' : body, reason === 'scope' ? 'other' : branch)
    applyOwner(
      db,
      stream,
      create('one', a, { locked: reason === 'locked', evidence: [{ message_id: a }, { message_id: b }] }),
    )
    if (reason === 'stale') source(db, b, 'Superseded', branch, 1)
    if (reason === 'conflict') applyDevice(db, stream, create('one', b, { body: 'other' }), 'B')
    deleteEntity(db, stream, a)
    expect(head(db, stream, 'one')).toBeUndefined()
  },
)
