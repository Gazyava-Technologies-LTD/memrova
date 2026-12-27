import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { isRecursive, memorySchema, type Memory } from '../memory/schema.js'
import { archiveReason, sameClaim, simple, type Fact } from './consolidate.js'
import { checked, idSchema, streamSchema, SyncError } from './protocol.js'
import { atomic, parseRow } from './store.js'
import { reviseConsolidated } from './write.js'

const pageSize = 64
const eligible = `r.payload->>'kind' IN ('fact','decision')
  AND r.payload->>'status' IN ('unverified','inferred')`
const heads = 'FROM memory_index i JOIN sync_revisions r USING(stream,entity_id,revision)'

type Evidence = Memory['evidence']
type Group = { canonical: Fact; evidence: Evidence; duplicates: Fact[] }

function combine(left: Evidence, right: Evidence) {
  const citations = new Map<string, Evidence[number]>()
  for (const citation of [...left, ...right]) {
    if (!citations.get(citation.message_id)?.conversation_id) citations.set(citation.message_id, citation)
  }
  return [...citations.values()]
}

function plan(db: DatabaseSync, stream: string, after?: string, limit = pageSize) {
  checked(streamSchema, stream)
  if (after !== undefined) checked(idSchema, after)
  const boundary = db.prepare('SELECT epoch,sequence FROM sync_streams WHERE stream=?').get(stream)
  const rows = db
    .prepare(
      `SELECT r.* ${heads} WHERE i.stream=? AND i.entity_id>? AND ${eligible}
      ORDER BY i.entity_id LIMIT ?`,
    )
    .all(stream, after ?? '', limit + 1)
  const previous = db.prepare(
    `SELECT r.* ${heads} WHERE i.stream=? AND i.entity_id<? AND ${eligible}
    AND r.payload->>'body'=? AND r.payload->>'kind'=? AND r.payload->>'status'=?
    AND r.payload->>'branch' IS ? AND (r.author='owner')=? ORDER BY i.entity_id`,
  )
  const referenced = db.prepare('SELECT 1 FROM sync_sources WHERE stream=? AND source_id=?')
  const sources = db.prepare(
    `SELECT s.source_id,e.conflicted,r.kind,r.server_seq,r.payload,t.entity_id AS deleted FROM sync_sources s
    LEFT JOIN sync_heads e ON e.stream=s.stream AND e.entity_id=s.source_id
    LEFT JOIN sync_revisions r ON r.stream=e.stream AND r.entity_id=e.entity_id AND r.revision=e.revision
    LEFT JOIN sync_tombstones t ON t.stream=s.stream AND t.entity_id=s.source_id
    WHERE s.stream=? AND s.entity_id=?`,
  )
  const groups = new Map<string, Group>()
  const archived = new Set<string>()
  function validate(row: ReturnType<typeof parseRow>) {
    if (
      row.kind !== 'memory' ||
      !simple(row.payload) ||
      !memorySchema.safeParse(row.payload).success ||
      isRecursive(db, stream, row.payload.body)
    )
      return
    const refs = Map.groupBy(row.payload.evidence, (citation) => citation.message_id)
    const branches = new Set<string | undefined>()
    // Historic dependencies also affect visibility. A merge must never refresh
    // a head when a correction, deletion or unresolved edge has made it stale.
    for (const source of sources.iterate(stream, row.entity_id)) {
      if (
        source.deleted ||
        source.kind !== 'message' ||
        source.conflicted !== 0 ||
        Number(source.server_seq) >= row.server_seq
      )
        return
      const { branch, conversation_id, redacted_text } = JSON.parse(String(source.payload))
      const id = String(source.source_id)
      if (
        refs
          .get(id)
          ?.some((citation) => citation.conversation_id && citation.conversation_id !== conversation_id)
      )
        return
      if (isRecursive(db, stream, redacted_text)) return
      branches.add(branch)
      refs.delete(id)
    }
    const [branch] = branches
    if (
      refs.size ||
      branches.size !== 1 ||
      (row.payload.branch !== undefined && branch !== undefined && row.payload.branch !== branch)
    )
      return
    return { row, branch }
  }

  const candidates = new Map(
    rows.slice(0, limit).map((raw) => [String(raw.entity_id), validate(parseRow(raw))]),
  )
  for (const duplicate of candidates.values()) {
    if (!duplicate || referenced.get(stream, duplicate.row.entity_id)) continue
    const { entity_id, payload, author } = duplicate.row
    const owner = author === 'owner'
    for (const old of previous.iterate(
      stream,
      entity_id,
      payload.body,
      payload.kind,
      payload.status,
      payload.branch ?? null,
      Number(owner),
    )) {
      const id = String(old.entity_id)
      if (archived.has(id)) continue
      const canonical = candidates.has(id) ? candidates.get(id) : validate(parseRow(old))
      if (!canonical || canonical.branch !== duplicate.branch || !sameClaim(canonical.row, payload, owner))
        continue
      const group = groups.get(id) ?? {
        canonical: canonical.row,
        evidence: canonical.row.payload.evidence,
        duplicates: [],
      }
      const evidence = combine(group.evidence, payload.evidence)
      if (evidence.length > 64) continue
      group.evidence = evidence
      group.duplicates.push(duplicate.row)
      groups.set(id, group)
      archived.add(entity_id)
      break
    }
  }
  const changes = [...groups.values()].map(({ canonical, evidence, duplicates }) => ({
    canonical_id: canonical.entity_id,
    duplicate_ids: duplicates.map((row) => row.entity_id),
    evidence_count: evidence.length,
    updates_evidence: !isDeepStrictEqual(canonical.payload.evidence, evidence),
  }))
  const confirmation = createHash('sha256')
    .update(JSON.stringify(['memrova-consolidation-v1', stream, boundary, after, [...groups.values()]]))
    .digest('hex')
  const next_after = rows.length > limit ? String(rows[limit - 1].entity_id) : null
  return {
    groups,
    report: {
      stream,
      scanned: Math.min(rows.length, limit),
      matches: archived.size,
      changes,
      next_after,
      confirmation,
    },
  }
}

export function previewConsolidation(db: DatabaseSync, stream: string, after?: string) {
  return atomic(db, () => plan(db, stream, after).report)
}

function archive(db: DatabaseSync, stream: string, { groups, report }: ReturnType<typeof plan>) {
  for (const { canonical, evidence, duplicates } of groups.values()) {
    if (!isDeepStrictEqual(canonical.payload.evidence, evidence))
      reviseConsolidated(db, stream, canonical, {
        ...canonical.payload,
        evidence,
        reason: 'Combined sources from equivalent memories',
      })
    for (const duplicate of duplicates)
      reviseConsolidated(db, stream, duplicate, {
        ...duplicate.payload,
        status: 'outdated',
        reason: archiveReason,
        // Retained provenance depends on the active claim. The standard
        // deletion walk can therefore purge both IDs, including on restore.
        edges: [
          {
            relation: 'depends_on',
            target: canonical.entity_id,
            evidence: duplicate.payload.evidence[0].message_id,
          },
        ],
      })
  }
  return { ...report, archived: report.matches }
}

export function applyConsolidation(db: DatabaseSync, stream: string, confirmation: string, after?: string) {
  return atomic(db, () => {
    const planned = plan(db, stream, after)
    if (planned.report.confirmation !== confirmation)
      throw new SyncError(409, 'consolidation_preview_changed')
    return archive(db, stream, planned)
  })
}

export function consolidateScheduledPage(db: DatabaseSync, stream: string, after?: string) {
  return atomic(db, () => archive(db, stream, plan(db, stream, after, 8)))
}
