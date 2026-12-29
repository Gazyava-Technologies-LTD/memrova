import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { isRecursive, type Memory } from '../memory/schema.js'
import { head, parseRow } from './store.js'
import type { Revision, Operation } from './protocol.js'

export type Fact = Extract<Revision, { kind: 'memory' }>
type Create = Extract<Operation, { type: 'memory.create' }>

// Only plain assertions are eligible. Structured evidence and authority need explicit revisions.
export function simple(p: Memory) {
  return (
    ['fact', 'decision'].includes(p.kind) &&
    ['unverified', 'inferred'].includes(p.status) &&
    !p.locked &&
    !p.pinned &&
    !p.verification &&
    !p.edges?.length &&
    !p.lifecycle
  )
}
function claim({ evidence: _, reason: __, ...rest }: Memory) {
  return rest
}

export function sameClaim(left: Fact, right: Memory, owner: boolean) {
  return (left.author === 'owner') === owner && isDeepStrictEqual(claim(left.payload), claim(right))
}

export const archiveReason = 'Consolidated into an equivalent memory'

export function isConsolidatedArchive(payload: Memory) {
  return (
    payload.status === 'outdated' &&
    payload.reason === archiveReason &&
    payload.edges?.length === 1 &&
    payload.edges[0].relation === 'depends_on'
  )
}

function consistent(db: DatabaseSync, stream: string, id: string) {
  return !!db
    .prepare('SELECT 1 FROM sync_heads WHERE stream=? AND entity_id=? AND conflicted=0')
    .get(stream, id)
}

export function consolidate(
  db: DatabaseSync,
  stream: string,
  op: Create,
  owner: boolean,
  existing?: Revision,
) {
  if (!simple(op.payload)) return
  const rows = existing
    ? [existing]
    : db
        .prepare(
          `SELECT r.* FROM sync_revisions r
    JOIN sync_heads h USING(stream,entity_id,revision)
    WHERE r.stream=? AND r.kind='memory' AND h.conflicted=0 AND r.payload->>'body'=?
    ORDER BY r.server_seq`,
        )
        .all(stream, op.payload.body)
        .map(parseRow)
  for (const row of rows) {
    if (
      row.kind !== 'memory' ||
      !simple(row.payload) ||
      !sameClaim(row, op.payload, owner) ||
      !consistent(db, stream, row.entity_id)
    )
      continue
    const sources = new Map(row.payload.evidence.map((e) => [e.message_id, e]))
    const size = sources.size
    for (const e of op.payload.evidence) if (!sources.has(e.message_id)) sources.set(e.message_id, e)
    // An unscoped device assertion must never combine evidence from different branches.
    const branches = new Set<string | undefined>()
    let stale = false
    for (const id of sources.keys()) {
      const original = head(db, stream, id)
      if (
        original?.kind !== 'message' ||
        !consistent(db, stream, id) ||
        (row.payload.evidence.some((e) => e.message_id === id) && original.server_seq > row.server_seq)
      ) {
        stale = true
        break
      }
      branches.add(original.payload.branch)
    }
    if (
      stale ||
      branches.size > 1 ||
      (op.payload.branch && !branches.has(undefined) && !branches.has(op.payload.branch))
    )
      continue
    if (sources.size > 64) return { row, full: true }
    if (sources.size === size) return { row, full: false }
    return {
      row,
      full: false,
      payload: {
        ...row.payload,
        evidence: [...sources.values()],
        reason: 'Additional source for the same claim',
      },
    }
  }
}

// A second citation alone does not establish that it supports the whole text.
// Only rebuild a verbatim assertion from a surviving, unchanged user message.
export function survivingFact(
  db: DatabaseSync,
  stream: string,
  entity: string,
  removed: ReadonlySet<string>,
): Fact | undefined {
  const row = head(db, stream, entity)
  if (row?.kind !== 'memory' || !simple(row.payload) || !consistent(db, stream, entity)) return
  const p = row.payload
  if (!p.evidence.some((e) => removed.has(e.message_id)) || isRecursive(db, stream, p.body)) return
  const evidence = p.evidence.filter(({ message_id: id }) => {
    if (removed.has(id) || !consistent(db, stream, id)) return false
    const proof = head(db, stream, id)
    return (
      proof?.kind === 'message' &&
      proof.server_seq < row.server_seq &&
      proof.payload.role === 'user' &&
      proof.payload.kind === 'text' &&
      proof.payload.branch === p.branch &&
      proof.payload.redacted_text === p.body
    )
  })
  if (!evidence.length) return
  const max = db
    .prepare('SELECT max(revision) AS n FROM sync_revisions WHERE stream=? AND entity_id=?')
    .get(stream, entity)!
  return {
    ...row,
    revision: Number(max.n) + 1,
    parent_rev: null,
    base_rev: null,
    resolved_id: null,
    created_at: new Date().toISOString(),
    payload: { ...p, evidence, reason: 'Rebuilt from remaining verbatim evidence' },
  }
}
