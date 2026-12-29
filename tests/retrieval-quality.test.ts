import { createHash } from 'node:crypto'
import { cpus, release } from 'node:os'
import type { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { connect } from '../packages/database/index.js'
import { messageSchema } from '../packages/database/messages.js'
import type { Memory } from '../packages/memory/schema.js'
import {
  getMemory,
  indexMemory,
  localConcepts,
  searchMemories,
  type Hit,
  type LocalEmbedding,
} from '../packages/search/index.js'
import { memoryTables } from '../packages/search/schema.js'
import { syncSchema } from '../packages/sync/schema.js'
import { deleteEntity } from '../packages/sync/server.js'
import { applyDevice, applyOwner } from '../packages/sync/write.js'
import {
  corpusVersion,
  entries,
  mainProject,
  queries,
  similarProject,
  type Entry,
  type Query,
} from './fixtures/retrieval-v2.js'

const cutoff = 5
const branch = 'main'
const sourceId = (id: string) =>
  createHash('sha256')
    .update('retrieval-v2:' + id)
    .digest('hex')
const entriesById = new Map(entries.map((entry) => [entry.id, entry]))

function original(entry: Entry, id = sourceId(entry.id), text = entry.source) {
  return {
    id,
    conversation_id: id,
    native_key: id,
    native_id: id,
    role: 'user',
    profile: 'retrieval-fixture',
    source: 'test',
    seq: 1,
    kind: 'text',
    origin_type: 'log',
    redacted_text: text,
    occurred_at: '2026-01-01T00:00:00Z',
    branch: entry.state === 'branch-source' ? 'experiment' : entry.branch,
  }
}

function seed(db: DatabaseSync, corpus: Entry[], vectors: boolean) {
  db.exec(messageSchema + syncSchema + memoryTables)
  let vectorWrites = 0
  for (const entry of corpus) {
    const stream = entry.stream ?? mainProject
    const { branch: entryBranch, worktree, device } = entry
    const scope = {
      branch: entryBranch ?? (entry.state === 'branch-source' ? 'experiment' : branch),
      worktree,
      device,
    }
    const initial = entry.superseded
      ? original(entry, sourceId(entry.id + '-prior'), 'Initial proposal: ' + entry.superseded)
      : original(entry)
    const put = (payload: ReturnType<typeof original>, base_rev: number | null) =>
      applyOwner(db, stream, {
        type: 'message.put',
        entity_id: payload.id,
        op_id: payload.id + '-' + base_rev,
        base_rev,
        payload,
      })
    expect(put(initial, null).outcome, entry.id).toBe('applied')
    const payload: Memory = {
      kind: 'decision',
      status: entry.state === 'outdated' ? 'outdated' : 'unverified',
      body: entry.superseded ?? entry.body,
      evidence: [{ message_id: initial.id, conversation_id: initial.conversation_id }],
      branch: entryBranch,
      worktree,
      device,
      ...(entry.state === 'expired' && { expires_at: '2000-01-01T00:00:00Z' }),
    }
    const create = { type: 'memory.create', entity_id: entry.id, op_id: entry.id, base_rev: null, payload }
    const receipt =
      entry.state === 'branch-source'
        ? applyDevice(db, stream, create, 'bench-b')
        : applyOwner(db, stream, create)
    expect(receipt.outcome, entry.id).toBe('applied')

    const canIndex = entry.state !== 'outdated' && entry.state !== 'expired'
    if (vectors) {
      expect(indexMemory(db, stream, entry.id, scope, localConcepts), entry.id).toBe(canIndex)
      vectorWrites += Number(canIndex)
    }
    const update = {
      type: 'memory.update',
      entity_id: entry.id,
      op_id: entry.id + '-update',
      base_rev: 1,
      payload,
    }
    if (entry.superseded) {
      const current = original(entry)
      expect(put(current, null).outcome).toBe('applied')
      expect(
        applyOwner(db, stream, {
          ...update,
          payload: { ...payload, body: entry.body, evidence: [{ message_id: current.id }] },
        }).revision,
      ).toBe(2)
      if (vectors) {
        expect(indexMemory(db, stream, entry.id, scope, localConcepts)).toBe(true)
        vectorWrites++
      }
    }
    if (entry.state === 'conflict') {
      expect(
        applyOwner(db, stream, {
          ...update,
          base_rev: null,
          type: 'memory.create',
          payload: { ...payload, body: entry.body + ' Variant B.' },
        }).outcome,
      ).toBe('conflict')
    }
    if (entry.state === 'deleted') expect(deleteEntity(db, stream, initial.id).deleted).toBe(2)
    if (entry.state === 'corrected-source') {
      expect(
        put({ ...initial, redacted_text: 'Correction: the incident report withdrew this claim.' }, 1)
          .revision,
      ).toBe(2)
    }
  }
  const count = (table: 'messages' | 'memory_index' | 'memory_fts' | 'memory_vectors') =>
    Number(db.prepare('SELECT count(*) n FROM ' + table).get()!.n)
  const sourceBytes = corpus.map((entry) => Buffer.byteLength(entry.source)).sort((a, b) => a - b)
  return {
    notes: corpus.length,
    messages: count('messages'),
    sourceBytes: {
      min: sourceBytes[0],
      median: sourceBytes[Math.floor(sourceBytes.length / 2)],
      max: sourceBytes.at(-1),
    },
    indexed: count('memory_index'),
    ftsRows: count('memory_fts'),
    vectorRows: count('memory_vectors'),
    vectorPayloadBytes: Number(
      db.prepare('SELECT coalesce(sum(length(vector)), 0) n FROM memory_vectors').get()!.n,
    ),
    vectorWrites,
  }
}

function accessible(entry: Entry, query: Query) {
  return (
    !entry.state &&
    (entry.stream ?? mainProject) === mainProject &&
    (!entry.branch || entry.branch === branch) &&
    (!entry.worktree || entry.worktree === query.scope?.worktree) &&
    (!entry.device || entry.device === query.scope?.device)
  )
}

function canOpenOriginal(db: DatabaseSync, hit: Hit, entry: Entry) {
  const source = hit.payload.evidence[0]
  return (
    source?.message_id === sourceId(entry.id) &&
    !!db
      .prepare('SELECT 1 FROM messages WHERE stream=? AND id=? AND redacted_text=?')
      .get(mainProject, source.message_id, entry.source)
  )
}

type Observation = {
  id: string
  group: Query['group']
  language: Query['language']
  mode: string
  results: number
  firstRank: number
  relevant: number
  retrieved: number
  leaks: string[]
  brokenEvidence: string[]
  unrelated: string[]
  exactButUnsupported: string[]
}

function measure(db: DatabaseSync, model?: LocalEmbedding) {
  const observations: Observation[] = queries.map((query) => {
    const { hits, mode } = searchMemories(
      db,
      mainProject,
      { branch, ...query.scope, query: query.text, limit: cutoff },
      model,
    )
    const relevant = new Set(query.relevant)
    return {
      id: query.id,
      group: query.group,
      language: query.language,
      mode,
      results: hits.length,
      firstRank: hits.findIndex((hit) => relevant.has(hit.entity_id)) + 1,
      relevant: relevant.size,
      retrieved: hits.filter((hit) => relevant.has(hit.entity_id)).length,
      leaks: hits
        .filter((hit) => {
          const entry = entriesById.get(hit.entity_id)
          return !entry || !accessible(entry, query) || hit.revision !== (entry.superseded ? 2 : 1)
        })
        .map((hit) => hit.entity_id),
      brokenEvidence: hits
        .filter((hit) => {
          const entry = entriesById.get(hit.entity_id)
          return !entry || !canOpenOriginal(db, hit, entry)
        })
        .map((hit) => hit.entity_id),
      unrelated: hits.filter((hit) => !relevant.has(hit.entity_id)).map((hit) => hit.entity_id),
      exactButUnsupported: hits
        .filter(
          (hit) =>
            !relevant.has(hit.entity_id) &&
            (hit.reasons.includes('exact') || hit.reasons.includes('exact identifier')),
        )
        .map((hit) => hit.entity_id),
    }
  })

  function summarize(items: Observation[]) {
    const answerable = items.filter((item) => item.relevant)
    const noAnswer = items.filter((item) => !item.relevant)
    const count = (predicate: (item: Observation) => boolean) => items.filter(predicate).length
    const mean = (score: (item: Observation) => number) =>
      answerable.length
        ? Number((answerable.reduce((total, item) => total + score(item), 0) / answerable.length).toFixed(4))
        : null
    return {
      queries: items.length,
      answerable: answerable.length,
      noAnswer: noAnswer.length,
      hitAt5: mean((item) => Number(item.firstRank > 0)),
      recallAt5: mean((item) => item.retrieved / item.relevant),
      mrrAt5: mean((item) => (item.firstRank ? 1 / item.firstRank : 0)),
      top1Wrong: count((item) => item.relevant > 0 && item.firstRank !== 1),
      missed: count((item) => item.relevant > 0 && item.firstRank === 0),
      unrelatedResults: items.reduce((total, item) => total + item.unrelated.length, 0),
      noAnswerWithResults: noAnswer.filter((item) => item.results > 0).length,
      exactButUnsupported: count((item) => item.exactButUnsupported.length > 0),
      leaks: items.reduce((total, item) => total + item.leaks.length, 0),
      brokenEvidence: items.reduce((total, item) => total + item.brokenEvidence.length, 0),
      vectorQueries: count((item) => item.mode === 'hybrid'),
    }
  }

  return {
    overall: summarize(observations),
    byGroup: Object.fromEntries(
      [...new Set(queries.map((item) => item.group))].map((group) => [
        group,
        summarize(observations.filter((item) => item.group === group)),
      ]),
    ),
    byLanguage: Object.fromEntries(
      ['ru', 'en'].map((language) => [
        language,
        summarize(observations.filter((item) => item.language === language)),
      ]),
    ),
    cases: observations.filter(
      (item) =>
        item.firstRank !== 1 ||
        item.retrieved < item.relevant ||
        item.leaks.length ||
        item.brokenEvidence.length ||
        item.exactButUnsupported.length,
    ),
  }
}

test('T14 v2 compares local FTS5 with real sqlite-vec on a manually labelled RU/EN corpus', () => {
  expect(new Set(queries.map((query) => query.text.toLowerCase().trim())).size).toBe(queries.length)
  expect(new Set(queries.map((query) => query.id)).size).toBe(queries.length)
  expect(entriesById.size).toBe(entries.length)
  expect(queries.filter((query) => query.relevant.length).length).toBeGreaterThanOrEqual(50)
  for (const query of queries) {
    for (const id of query.relevant) {
      expect(entriesById.has(id), query.id).toBe(true)
      expect(accessible(entriesById.get(id)!, query), query.id).toBe(true)
    }
  }

  const { db, vectorVersion } = connect(':memory:')
  try {
    const stats = seed(db, entries, !!vectorVersion)
    expect(stats.ftsRows).toBe(stats.indexed)
    // The closed records exist and can be retrieved under their corresponding scopes.
    for (const [stream, id, scope] of [
      [similarProject, 'near-project-retry', { branch }],
      [mainProject, 'near-worktree-queue', { branch, worktree: 'green' }],
      [mainProject, 'near-device-path', { branch, device: 'bench-b' }],
      [mainProject, 'near-branch-drain', { branch: 'experiment' }],
      [mainProject, 'near-archive-branch', { branch: 'experiment' }],
    ] as const) {
      expect(getMemory(db, stream, id, scope)?.entity_id).toBe(id)
      expect(getMemory(db, mainProject, id, { branch })).toBeUndefined()
    }
    const fts = measure(db)
    const hybrid = vectorVersion ? measure(db, localConcepts) : null
    console.log(
      JSON.stringify({
        corpusVersion,
        cutoff,
        environment: {
          platform: process.platform,
          architecture: process.arch,
          release: release(),
          cpu: cpus()[0]?.model,
          node: process.version,
          sqlite: db.prepare('SELECT sqlite_version() v').get()!.v,
          vectorVersion,
        },
        model: { id: localConcepts.model, dimension: localConcepts.dimension },
        stats,
        fts,
        hybrid,
      }),
    )
    expect(fts.overall.leaks).toBe(0)
    expect(fts.overall.brokenEvidence).toBe(0)
    for (const model of [undefined, ...(hybrid ? [localConcepts] : [])]) {
      expect(
        searchMemories(
          db,
          mainProject,
          {
            branch,
            query: 'Where is ui/render/glyph-cache.ts configured?',
          },
          model,
        ).hits.map((hit) => hit.entity_id),
      ).toEqual(['exact-font'])
      expect(
        searchMemories(
          db,
          mainProject,
          {
            branch,
            query: 'Как здесь использовать --warp-quarter?',
          },
          model,
        ).hits,
      ).toEqual([])
      expect(
        searchMemories(
          db,
          mainProject,
          {
            branch,
            query: 'What does CURSOR_LOOP mean?',
          },
          model,
        ).hits,
      ).toEqual([])
      expect(
        searchMemories(
          db,
          mainProject,
          {
            branch,
            query: 'Which gull species breed on Skomer Island?',
          },
          model,
        ).hits,
      ).toEqual([])
    }
    if (process.env.MEMROVA_REQUIRE_RETRIEVAL_VECTORS === '1') expect(vectorVersion).toBeTruthy()
    if (hybrid) {
      expect(stats.vectorRows).toBeGreaterThan(0)
      expect(hybrid.overall.vectorQueries).toBeGreaterThan(0)
      expect(hybrid.overall.leaks).toBe(0)
      expect(hybrid.overall.brokenEvidence).toBe(0)
      expect(hybrid.overall.hitAt5).toBeGreaterThanOrEqual(0.9)
      expect(hybrid.overall.mrrAt5).toBeGreaterThan(fts.overall.mrrAt5 ?? 0)
    }
  } finally {
    db.close()
  }
})

test('ranked search skips a full page of hidden ties and closes the cursor at the visible cutoff', () => {
  const { db, vectorVersion } = connect(':memory:')
  const note = { body: 'Restore database backup', source: 'Confirmed backup restore.' }
  const hidden = Array.from({ length: 32 }, (_, i): Entry => ({
    ...note,
    id: 'hidden-' + i,
    ...(i % 2 ? { branch: 'other' } : { state: 'branch-source' as const }),
  }))
  const visible = Array.from({ length: 12 }, (_, i) => ({ ...note, id: 'visible-' + (11 - i) }))
  try {
    seed(db, [...hidden, ...visible], Boolean(vectorVersion))
    for (const model of vectorVersion ? [undefined, localConcepts] : [undefined]) {
      const { hits } = searchMemories(db, mainProject, { branch, query: 'restore', limit: 2 }, model)
      expect(hits.map((hit) => hit.entity_id)).toEqual(['visible-0', 'visible-1'])
      expect(hits[0].reasons).toContain('fts5')
      if (model) expect(hits[0].reasons).toContain('vector')
      db.exec('VACUUM')
    }
    expect(deleteEntity(db, mainProject, sourceId('visible-0')).deleted).toBe(2)
    const result = searchMemories(db, mainProject, { branch, query: 'restore', limit: 1 }, localConcepts)
    expect(result.hits.map((hit) => hit.entity_id)).toEqual(['visible-1'])
  } finally {
    db.close()
  }
})

test('literal lookup verifies full paths including case-folded Unicode and Windows separators', () => {
  const { db } = connect(':memory:', false)
  try {
    const path = 'Документы\\План.md'
    seed(
      db,
      [
        {
          id: 'target',
          body: 'Use ' + path + ' as the build plan.',
          source: 'The current plan was approved.',
        },
        { id: 'copy', body: 'Backup copy is ' + path + '.old.', source: 'An older copy is available.' },
        {
          id: 'other',
          body: 'Read План.md for this separate project.',
          source: 'The other plan was approved.',
        },
      ],
      false,
    )
    const { hits } = searchMemories(db, mainProject, {
      branch,
      query: 'где лежит ' + path.toLowerCase() + '?',
    })
    expect(hits.map((hit) => hit.entity_id)).toEqual(['target'])
  } finally {
    db.close()
  }
})
