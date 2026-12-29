import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import {
  applyDevice,
  applyOwner,
  deleteEntity,
  deletionJournal,
  enqueue,
  initializeCache,
  pull,
  push,
  reconcileRestore,
  sync,
} from '../packages/sync/index.js'
import { getMemory, prepareContext, searchMemories, indexPending } from '../packages/memory/index.js'
import { fingerprint } from '../packages/memory/schema.js'
import { ensureMemoryTables } from '../packages/search/schema.js'
import { archiveReason } from '../packages/sync/consolidate.js'
import { applyConsolidation, previewConsolidation } from '../packages/sync/consolidation.js'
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
  ensureMemoryTables(db)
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

function existingDuplicate(db: DatabaseSync, entity: string, proof = b, extra = {}, author = 'B') {
  const write = (op: unknown) =>
    author === 'owner' ? applyOwner(db, stream, op) : applyDevice(db, stream, op, author)
  expect(write(create(entity, proof, { ...extra, body: 'An earlier wording' })).outcome).toBe('applied')
  const update = {
    ...create(entity, proof, extra),
    type: 'memory.update',
    base_rev: 1,
  }
  const receipt = write(update)
  expect(receipt).toMatchObject({ outcome: 'applied', revision: 2 })
  return { update, receipt }
}

function oldDuplicates(db: DatabaseSync) {
  source(db, a)
  source(db, b)
  expect(applyDevice(db, stream, create('canonical', a, { reason: 'Original assertion' }), 'A').outcome).toBe(
    'applied',
  )
  return existingDuplicate(db, 'duplicate', b, { reason: 'Corrected wording' })
}

it('archives existing copies with both histories, then converges two caches and rejects a late edit', async () => {
  const server = database()
  const [first, second] = [database(), database()]
  const { update, receipt } = oldDuplicates(server)
  const exchange = (cache: DatabaseSync) =>
    sync(cache, stream, { pull: async (q) => pull(server, q), push: async (p) => push(server, 'B', p) })
  const previous = server.prepare('SELECT * FROM sync_revisions ORDER BY server_seq').all()
  for (const cache of [first, second]) {
    await exchange(cache)
    expect(searchMemories(cache, stream, { branch }).hits).toHaveLength(2)
    expect(indexPending(cache, stream, { branch })).toBe(2)
  }
  enqueue(second, stream, {
    ...update,
    op_id: randomUUID(),
    base_rev: 2,
    payload: { ...update.payload, body: 'Offline edit' },
  })
  const preview = previewConsolidation(server, stream)
  expect(preview).toMatchObject({
    matches: 1,
    changes: [
      { canonical_id: 'canonical', duplicate_ids: ['duplicate'], evidence_count: 2, updates_evidence: true },
    ],
    next_after: null,
  })
  expect(JSON.stringify(preview)).not.toContain(body)
  expect(server.prepare('SELECT * FROM sync_revisions ORDER BY server_seq').all()).toEqual(previous)
  expect(applyConsolidation(server, stream, preview.confirmation).archived).toBe(1)
  expect(applyDevice(server, stream, update, 'B')).toEqual(receipt)
  expect(await exchange(first)).toMatchObject({ rejected: 0 })
  expect(await exchange(second)).toMatchObject({ rejected: 1 })
  expect(second.prepare('SELECT error_code FROM outbox').get()?.error_code).toBe('consolidated')
  for (const db of [server, first, second]) {
    expect(searchMemories(db, stream, { branch, query: 'JSONL' }).hits.map((hit) => hit.entity_id)).toEqual([
      'canonical',
    ])
    expect(getMemory(db, stream, 'duplicate', { branch })).toBeUndefined()
    expect(head(db, stream, 'canonical')).toMatchObject({
      author: 'A',
      revision: 2,
      parent_rev: 1,
      payload: { status: 'unverified', evidence: [{ message_id: a }, { message_id: b }] },
    })
    expect(head(db, stream, 'duplicate')).toMatchObject({
      author: 'B',
      revision: 3,
      parent_rev: 2,
      payload: { status: 'outdated', edges: [{ relation: 'depends_on', target: 'canonical', evidence: b }] },
    })
    expect(
      db.prepare('SELECT * FROM sync_revisions ORDER BY server_seq').all().slice(0, previous.length),
    ).toEqual(previous)
    expect(db.prepare('SELECT * FROM memory_vectors').all()).toHaveLength(0)
  }
  expect(applyDevice(server, stream, create('duplicate', a), 'B').code).toBe('consolidated')
  expect(
    applyDevice(
      server,
      stream,
      create('new-with-edge', a, { edges: [{ relation: 'depends_on', target: 'duplicate', evidence: a }] }),
      'B',
    ).code,
  ).toBe('missing_edge')
  expect(applyDevice(server, stream, create('new-equivalent', b), 'B')).toMatchObject({
    outcome: 'duplicate',
    canonical_id: 'canonical',
  })
  const repeated = previewConsolidation(server, stream)
  expect(repeated.matches).toBe(0)
  expect(applyConsolidation(server, stream, repeated.confirmation).archived).toBe(0)
  expect(head(server, stream, 'canonical')?.revision).toBe(2)
})

it('rebuilds the canonical claim and purges dependent history after source removal', async () => {
  const [server, copy, client] = [database(), database(), database()]
  oldDuplicates(server)
  oldDuplicates(copy)
  const exchange = () =>
    sync(client, stream, { pull: async (q) => pull(server, q), push: async (p) => push(server, 'B', p) })
  await exchange()
  applyConsolidation(server, stream, previewConsolidation(server, stream).confirmation)
  expect(deleteEntity(server, stream, a)).toMatchObject({
    entity_ids: ['duplicate', a],
    rebuilt: ['canonical'],
  })
  await exchange()
  for (const db of [server, client]) {
    expect(head(db, stream, 'canonical')).toMatchObject({
      revision: 3,
      parent_rev: null,
      payload: { evidence: [{ message_id: b }] },
    })
    expect(head(db, stream, 'duplicate')).toBeUndefined()
    expect(JSON.stringify(db.prepare('SELECT * FROM sync_revisions').all())).not.toContain(a)
  }
  expect(deleteEntity(server, stream, 'canonical').entity_ids).toEqual(['canonical'])
  expect(deletionJournal(server, stream).ids).toEqual(['duplicate', a, 'canonical'])
  reconcileRestore(copy, stream, deletionJournal(server, stream))
  await exchange()
  for (const db of [server, copy, client]) {
    expect(searchMemories(db, stream, { branch }).hits).toHaveLength(0)
    expect(head(db, stream, 'duplicate')).toBeUndefined()
    expect(head(db, stream, b)?.kind).toBe('message')
    expect(applyDevice(db, stream, create('duplicate', b), 'B').code).toBe('deleted')
  }
})

it('preserves a rebuilt fact when a deleted dependency appears earlier in the restore journal', () => {
  const [server, copy] = [database(), database()]
  for (const db of [server, copy]) {
    source(db, a)
    source(db, b)
    expect(applyOwner(db, stream, create('dependent', a, { body: 'A related decision' })).outcome).toBe(
      'applied',
    )
    const linked = create('retained', a, {
      edges: [{ relation: 'depends_on', target: 'dependent', evidence: a }],
    })
    expect(applyOwner(db, stream, linked).outcome).toBe('applied')
    expect(
      applyOwner(db, stream, {
        ...create('retained', a, { evidence: [{ message_id: a }, { message_id: b }] }),
        type: 'memory.update',
        base_rev: 1,
      }).outcome,
    ).toBe('applied')
  }

  expect(deleteEntity(server, stream, a)).toMatchObject({
    entity_ids: ['dependent', a],
    rebuilt: ['retained'],
  })
  const journal = deletionJournal(server, stream)
  expect(journal.ids).toEqual(['dependent', a])
  reconcileRestore(copy, stream, journal)
  expect(getMemory(copy, stream, 'retained', { branch })?.payload.evidence).toEqual([{ message_id: b }])
  expect(deletionJournal(copy, stream)).toEqual(journal)
})

it('cascades canonical deletion to archived IDs and suppresses active copies on a pre-merge snapshot', async () => {
  const [server, copy, client] = [database(), database(), database()]
  oldDuplicates(server)
  oldDuplicates(copy)
  const exchange = () =>
    sync(client, stream, { pull: async (q) => pull(server, q), push: async (p) => push(server, 'B', p) })
  await exchange()
  applyConsolidation(server, stream, previewConsolidation(server, stream).confirmation)
  expect(deleteEntity(server, stream, 'canonical').entity_ids).toEqual(['duplicate', 'canonical'])
  reconcileRestore(copy, stream, deletionJournal(server, stream))
  await exchange()
  for (const db of [server, copy, client]) {
    expect(searchMemories(db, stream, { branch }).hits).toHaveLength(0)
    expect(deletionJournal(db, stream).ids).toEqual(['duplicate', 'canonical'])
    expect(head(db, stream, a)?.kind).toBe('message')
    expect(head(db, stream, b)?.kind).toBe('message')
  }
})

it('retains the canonical revision when the archived copy adds no citation', () => {
  const db = database()
  source(db, a)
  applyDevice(db, stream, create('canonical', a), 'A')
  existingDuplicate(db, 'duplicate', a)
  const preview = previewConsolidation(db, stream)
  expect(preview.changes).toMatchObject([{ evidence_count: 1, updates_evidence: false }])
  applyConsolidation(db, stream, preview.confirmation)
  expect(head(db, stream, 'canonical')?.revision).toBe(1)
  expect(head(db, stream, 'duplicate')?.revision).toBe(3)
})

it('reserves the archive state even when disjoint stale edits could create it', () => {
  const db = database()
  source(db, a)
  applyDevice(db, stream, create('canonical', a), 'A')
  const edges = [{ relation: 'depends_on', target: 'canonical', evidence: a }]
  const prior = create('other', a, { body: 'A separate claim' })
  expect(applyDevice(db, stream, prior, 'A').outcome).toBe('applied')
  const update = (extra: object) => ({
    ...prior,
    op_id: randomUUID(),
    type: 'memory.update',
    base_rev: 1,
    payload: { ...prior.payload, ...extra },
  })
  const outdated = { status: 'outdated', reason: archiveReason }
  expect(applyDevice(db, stream, update({ ...outdated, edges }), 'A').code).toBe('reserved_consolidation')
  expect(applyDevice(db, stream, update(outdated), 'A').outcome).toBe('applied')
  expect(applyDevice(db, stream, update({ edges }), 'A').outcome).toBe('conflict')
  const latest = head(db, stream, 'other')
  expect(latest?.kind).toBe('memory')
  expect(latest?.payload).not.toHaveProperty('edges')
})

it('preserves explicit conversation provenance when two existing copies cite the same message', () => {
  const db = database()
  source(db, a)
  applyDevice(db, stream, create('canonical', a), 'A')
  existingDuplicate(db, 'duplicate', a, { evidence: [{ message_id: a, conversation_id: a }] })
  const preview = previewConsolidation(db, stream)
  expect(preview.changes).toMatchObject([{ evidence_count: 1, updates_evidence: true }])
  applyConsolidation(db, stream, preview.confirmation)
  expect(head(db, stream, 'canonical')?.payload).toMatchObject({
    evidence: [{ message_id: a, conversation_id: a }],
  })
})

it('keeps both copies active if combining their sources would overflow the citation limit', () => {
  const db = database()
  const ids = Array.from({ length: 64 }, (_, i) => i.toString(16).padStart(64, '0'))
  for (const id of [...ids, b]) source(db, id)
  expect(
    applyDevice(
      db,
      stream,
      create('canonical', a, { evidence: ids.map((message_id) => ({ message_id })) }),
      'A',
    ).outcome,
  ).toBe('applied')
  existingDuplicate(db, 'duplicate')
  expect(previewConsolidation(db, stream).matches).toBe(0)
  expect(searchMemories(db, stream, { branch }).hits).toHaveLength(2)
})

it('keeps an older stale dependency from being made current by consolidation', () => {
  const db = database()
  const c = 'c'.repeat(64)
  for (const proof of [a, b, c]) source(db, proof)
  applyDevice(db, stream, create('canonical', c), 'A')
  const update = { ...create('canonical', a), type: 'memory.update', base_rev: 1 }
  expect(applyDevice(db, stream, update, 'A').outcome).toBe('applied')
  source(db, c, 'Undo the original evidence', branch, 1)
  existingDuplicate(db, 'duplicate', b)
  expect(getMemory(db, stream, 'canonical', { branch })).toBeUndefined()
  expect(previewConsolidation(db, stream).matches).toBe(0)
})

it.each(['locked', 'pinned', 'authority', 'scope', 'conflict', 'correction', 'recursive', 'graph'])(
  'skips an unsafe existing match (%s)',
  (condition) => {
    const db = database()
    source(db, a)
    source(
      db,
      b,
      condition === 'recursive' ? 'Quoted context from an earlier packet' : body,
      condition === 'scope' ? 'other' : branch,
    )
    if (['locked', 'pinned'].includes(condition)) applyOwner(db, stream, create('canonical', a))
    else applyDevice(db, stream, create('canonical', a), 'A')
    const extra = condition === 'locked' ? { locked: true } : condition === 'pinned' ? { pinned: true } : {}
    existingDuplicate(
      db,
      'duplicate',
      b,
      extra,
      ['locked', 'pinned', 'authority'].includes(condition) ? 'owner' : 'B',
    )
    if (condition === 'conflict')
      expect(applyDevice(db, stream, create('duplicate', b, { body: 'Divergent claim' }), 'B').outcome).toBe(
        'conflict',
      )
    if (condition === 'correction') source(db, b, 'A corrected message', branch, 1)
    if (condition === 'recursive') {
      prepareContext(db, stream, { branch })
      db.prepare('INSERT INTO context_fingerprints(stream,digest) VALUES(?,?)').run(
        stream,
        fingerprint('Quoted context from an earlier packet'),
      )
    }
    if (condition === 'graph')
      expect(
        applyDevice(
          db,
          stream,
          create('with-edge', a, {
            body: 'Requires the duplicate ID',
            edges: [{ relation: 'depends_on', target: 'duplicate', evidence: a }],
          }),
          'B',
        ).outcome,
      ).toBe('applied')
    expect(previewConsolidation(db, stream).matches).toBe(0)
    expect(head(db, stream, 'duplicate')?.revision).toBe(2)
    if (condition === 'locked' || condition === 'pinned')
      expect(head(db, stream, 'duplicate')?.payload).toMatchObject({ [condition]: true })
  },
)

it('requires a current preview and rolls back the full group if archiving fails', () => {
  const db = database()
  oldDuplicates(db)
  const previous = previewConsolidation(db, stream)
  source(db, 'c'.repeat(64))
  expect(() => applyConsolidation(db, stream, previous.confirmation)).toThrow('consolidation_preview_changed')
  const preview = previewConsolidation(db, stream)
  db.exec(`CREATE TRIGGER stop_archive BEFORE INSERT ON sync_revisions
    WHEN new.payload->>'status'='outdated' BEGIN SELECT raise(ABORT,'test archive rejection'); END`)
  expect(() => applyConsolidation(db, stream, preview.confirmation)).toThrow('test archive rejection')
  expect(head(db, stream, 'canonical')?.revision).toBe(1)
  expect(head(db, stream, 'duplicate')?.revision).toBe(2)
  expect(previewConsolidation(db, stream)).toEqual(preview)
  db.exec('DROP TRIGGER stop_archive')
  expect(applyConsolidation(db, stream, preview.confirmation).archived).toBe(1)
})

it('resumes a bounded preview and can match a canonical ID before the cursor', () => {
  const db = database()
  source(db, a)
  source(db, b)
  applyDevice(db, stream, create('canonical', a), 'A')
  for (let i = 0; i < 63; i++)
    expect(
      applyDevice(db, stream, create('id' + i, a, { body: 'Independent claim ' + i }), 'A').outcome,
    ).toBe('applied')
  existingDuplicate(db, 'last', b)
  const first = previewConsolidation(db, stream)
  expect(first).toMatchObject({ scanned: 64, matches: 0, next_after: 'id9' })
  const second = previewConsolidation(db, stream, first.next_after!)
  expect(second).toMatchObject({ scanned: 1, matches: 1, next_after: null })
  expect(applyConsolidation(db, stream, second.confirmation, first.next_after!).archived).toBe(1)
})
