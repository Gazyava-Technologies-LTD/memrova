import { localConcepts } from './concepts.js'
import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { z } from 'zod'
import { contextInput, type Memory } from '../memory/schema.js'
import { lexicalTerms, literalParts, literalPhrase, technicalLiterals } from './query.js'
import { ensureMemoryTables } from './schema.js'

export const searchInput = contextInput
  .pick({
    branch: true,
    device: true,
    worktree: true,
    head: true,
    query: true,
  })
  .extend({ limit: z.int().min(1).max(100).default(10) })

export type Scope = z.input<typeof searchInput>

export interface Hit {
  entity_id: string
  revision: number
  payload: Memory
  score: number
  reasons: string[]
}

function hit(row: Record<string, SQLOutputValue>): Hit {
  return {
    entity_id: String(row.entity_id),
    revision: Number(row.revision),
    payload: JSON.parse(String(row.payload)) as Memory,
    score: 0,
    reasons: [],
  }
}

// Both vector and lexical candidates are filtered in SQL before any cutoff.
// Evidence must still resolve to an unambiguous original in this stream.
// Without the reverse index SQLite can walk all sources for this stream
// once per candidate using the (stream,source_id,entity_id) primary key.
export const sourcesAvailable = `NOT EXISTS (
  SELECT 1 FROM sync_sources s INDEXED BY sync_references LEFT JOIN sync_heads e
    ON e.stream=s.stream AND e.entity_id=s.source_id
  LEFT JOIN sync_revisions latest ON latest.stream=e.stream AND latest.entity_id=e.entity_id
    AND latest.revision=e.revision
  WHERE s.stream=r.stream AND s.entity_id=r.entity_id
    AND (latest.entity_id IS NULL OR e.conflicted OR latest.server_seq > r.server_seq
      OR (r.author<>'owner' AND latest.payload->>'branch' IS NOT NULL AND latest.payload->>'branch'<>?))
)`
export function memoryVisibility(
  row: string,
  { stream = '?', branch = '?', worktree = '?', device = '?', now = "'now'" } = {},
) {
  return `${row}.stream=${stream}
    AND (${row}.payload->>'branch' IS NULL OR ${row}.payload->>'branch'=${branch})
    AND (${row}.payload->>'worktree' IS NULL OR ${row}.payload->>'worktree'=${worktree})
    AND (${row}.payload->>'device' IS NULL OR ${row}.payload->>'device'=${device})
    AND (${row}.payload->>'expires_at' IS NULL OR julianday(${row}.payload->>'expires_at') > julianday(${now}))
    AND ${row}.payload->>'status' NOT IN ('conflicted','outdated')
    AND ${row}.payload->>'lifecycle' IS NOT 'done'`
}
const visible = `${memoryVisibility('r')} AND ${sourcesAvailable}`
const fromIndex = `FROM memory_index i JOIN sync_revisions r USING(stream,entity_id,revision)`
// For recent and pending work the planner can otherwise choose server_seq
// order, decoding every chat revision before finding even an empty index.
// Constrain the active set first. Keep FTS free to start with MATCH.
const activeFirst = `FROM memory_index i CROSS JOIN sync_revisions r USING(stream,entity_id,revision)`
const args = (stream: string, scope: Scope) => [
  stream,
  scope.branch,
  scope.worktree ?? null,
  scope.device ?? null,
  scope.branch,
]

function scopedHit(db: DatabaseSync, stream: string, entity: string, scope: Scope) {
  const row = db
    .prepare(`SELECT r.* ${fromIndex} WHERE ${visible} AND r.entity_id=?`)
    .get(...args(stream, scope), entity)
  return row && hit(row)
}

function accessibleEdges(db: DatabaseSync, stream: string, memory: Hit, scope: Scope) {
  if (memory.payload.edges) {
    memory.payload.edges = memory.payload.edges.filter((edge) => scopedHit(db, stream, edge.target, scope))
  }
}

export function getMemory(db: DatabaseSync, stream: string, entity: string, scope: Scope) {
  const filter = searchInput.parse(scope)
  ensureMemoryTables(db)
  const memory = scopedHit(db, stream, entity, filter)
  if (memory) accessibleEdges(db, stream, memory, filter)
  return memory
}

export function memoryGraph(db: DatabaseSync, stream: string, entity: string, scope: Scope) {
  const memory = getMemory(db, stream, entity, scope)
  if (!memory) return undefined
  const ids = [...new Set(memory.payload.edges?.map((e) => e.target))]
  return { memory, neighbors: ids.map((id) => getMemory(db, stream, id, scope)!) }
}

// The model identifier must include the model version. Only whole-memory
// embeddings are accepted here. No network request or model download is implicit.
export interface LocalEmbedding {
  model: string
  dimension: number
  encode(text: string): Float32Array
}

function vector(model: LocalEmbedding, text: string) {
  const v = model.encode(text)
  if (
    !model.model ||
    !v.length ||
    v.length !== model.dimension ||
    v.length > 8192 ||
    !v.every(Number.isFinite)
  )
    throw new Error('Invalid local embedding')
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength)
}

export function indexMemory(
  db: DatabaseSync,
  stream: string,
  id: string,
  scope: Scope,
  model: LocalEmbedding,
) {
  const current = getMemory(db, stream, id, scope)
  if (!current) return false
  const body = current.payload.body
  const hash = createHash('sha256').update(body).digest('hex')
  const embedding = vector(model, body)
  // Recheck the revision and visibility after inference, outside the write lock.
  return (
    db
      .prepare(
        `INSERT OR REPLACE INTO memory_vectors(key,model,dimension,input_hash,vector)
    SELECT i.key,?,?,?,? ${fromIndex} WHERE ${visible} AND r.entity_id=? AND r.revision=?`,
      )
      .run(model.model, model.dimension, hash, embedding, ...args(stream, scope), id, current.revision)
      .changes === 1
  )
}

export function searchMemories(db: DatabaseSync, stream: string, input: Scope, model?: LocalEmbedding) {
  const scope = searchInput.parse(input)
  ensureMemoryTables(db)
  const query = scope.query?.trim() ?? ''
  const literals = technicalLiterals(query)
  const terms = literals.length ? literals.map(literalPhrase) : lexicalTerms(query)
  const results = new Map<string, Hit>()
  function merge(rows: Record<string, SQLOutputValue>[], reason: string) {
    rows.forEach((row, i) => {
      const item = results.get(String(row.entity_id)) ?? hit(row)
      item.reasons.push(reason)
      item.score += 1 / (61 + i)
      // Similarities carry more information than nearby reciprocal ranks.
      if (reason === 'vector') item.score += (1 - Number(row.distance)) / 60
      results.set(item.entity_id, item)
    })
  }
  const filters = args(stream, scope)
  const pool = scope.limit * 4
  // Keep the ordered cursor open while checking scope in the same SQLite snapshot.
  // Only keys and scores are ranked. Fetch payloads only after the visibility check,
  // and count eligible rows rather than truncating a page of unfiltered matches.
  function ranked(candidates: Iterable<Record<string, SQLOutputValue>>) {
    const read = db.prepare(`SELECT r.* ${activeFirst} WHERE i.key=? AND ${visible}`)
    const rows = []
    for (const candidate of candidates) {
      const row = read.get(candidate.key, ...filters)
      if (row) rows.push({ ...row, distance: candidate.distance ?? null })
      if (rows.length === pool) break
    }
    return rows
  }
  if (!query) {
    merge(
      db
        .prepare(
          `SELECT r.* ${activeFirst} WHERE i.stream=? AND ${visible}
      ORDER BY (r.payload->>'pinned' IS 1) DESC, r.server_seq DESC LIMIT ?`,
        )
        .all(stream, ...filters, pool),
      'recent',
    )
  } else if (terms.length) {
    const match = terms.map((t) => '"' + t + '"').join(' OR ')
    // SQLite's lower() folds ASCII. Check Unicode spelling and token boundaries in the original text.
    const asciiLiterals = literals.every((literal) => /^[\x00-\x7F]+$/u.test(literal)) ? literals : []
    const literalFilter = asciiLiterals.length
      ? ' AND (' + asciiLiterals.map(() => "instr(lower(r.payload->>'body'),?)>0").join(' OR ') + ')'
      : ''
    const rows = literals.length
      ? db
          .prepare(
            `SELECT r.* ${fromIndex} JOIN memory_fts f ON f.rowid=i.key
      WHERE ${visible} AND memory_fts MATCH ?${literalFilter} ORDER BY rank,r.entity_id LIMIT ?`,
          )
          .all(...filters, match, ...asciiLiterals, pool)
      : ranked(
          db
            .prepare(
              `SELECT i.key FROM memory_fts f CROSS JOIN memory_index i ON i.key=f.rowid
            WHERE memory_fts MATCH ? AND i.stream=? ORDER BY f.rank,i.entity_id`,
            )
            .iterate(match, stream),
        )
    merge(
      literals.length
        ? rows.filter((row) => {
            const parts = new Set(literalParts(hit(row).payload.body.toLowerCase()))
            return literals.some((literal) => parts.has(literal))
          })
        : rows,
      literals.length ? 'exact identifier' : 'fts5',
    )
  }
  let mode = query ? 'fts5' : 'recent'
  let fallback: string | undefined
  if (model && literals.length) fallback = 'exact identifier lookup'
  else if (model && query) {
    const hasVec = db.prepare("SELECT 1 FROM pragma_function_list WHERE name='vec_distance_cosine'").get()
    if (!hasVec) fallback = 'sqlite-vec unavailable'
    else {
      let embedding
      try {
        embedding = vector(model, query)
      } catch {
        fallback = 'invalid local embedding'
      }
      if (embedding) {
        const rows = ranked(
          db
            .prepare(
              `SELECT i.key,vec_distance_cosine(v.vector,?) distance
            FROM memory_index i CROSS JOIN memory_vectors v ON v.key=i.key
            WHERE i.stream=? AND v.model=? AND v.dimension=? AND distance < 1
            ORDER BY distance,i.entity_id`,
            )
            .iterate(embedding, stream, model.model, model.dimension),
        )
        if (rows.length) {
          merge(rows, 'vector')
          mode = 'hybrid'
        } else fallback = 'no compatible vector matches'
      }
    }
  } else if (query) fallback = 'local model not configured'

  const hits = [...results.values()]
  for (const item of hits) {
    const p = item.payload
    const boost = (reason: string, amount: number) => {
      item.reasons.push(reason)
      item.score += amount
    }
    if (query && p.body.toLowerCase().includes(query.toLowerCase())) boost('exact', 0.03)
    if (p.pinned) boost('pin', 0.008)
    if (p.branch) boost('branch', 0.003)
    if (p.worktree) boost('worktree', 0.003)
    if (p.status === 'verified' && p.verification?.head === scope.head) boost('matching verified head', 0.002)
    else if (p.status === 'verified') item.reasons.push('verification for another snapshot')
  }
  hits.sort((a, b) => b.score - a.score || (a.entity_id < b.entity_id ? -1 : 1))
  const selected = hits.slice(0, scope.limit)
  for (const memory of selected) accessibleEdges(db, stream, memory, scope)
  return { mode, fallback, hits: selected }
}

export { localConcepts }

// A bounded worker pass for a single authorized scope. Users of heavyweight
// encoders can also call indexMemory individually from their worker queue.
export function indexPending(
  db: DatabaseSync,
  stream: string,
  scope: Scope,
  model: LocalEmbedding = localConcepts,
) {
  const filter = searchInput.parse(scope)
  ensureMemoryTables(db)
  const rows = db
    .prepare(
      `SELECT r.entity_id ${activeFirst}
    WHERE i.stream=? AND ${visible} AND NOT EXISTS (
      SELECT 1 FROM memory_vectors v WHERE v.key=i.key AND v.model=? AND v.dimension=?
    ) ORDER BY r.server_seq DESC LIMIT ?`,
    )
    .all(stream, ...args(stream, filter), model.model, model.dimension, filter.limit)
  let indexed = 0
  for (const row of rows) {
    if (indexMemory(db, stream, String(row.entity_id), filter, model)) indexed++
  }
  return indexed
}
