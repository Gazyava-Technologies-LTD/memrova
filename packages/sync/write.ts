import { consolidate, isConsolidatedArchive, type Fact } from './consolidate.js'
import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { reconcileHistoryMessage, sameHistoryIdentity } from '../adapters/schema.js'
import { resolutionSchema } from '../core/http.js'
import { preparedSql } from '../database/statements.js'
import { evidenceIds, isRecursive, type Memory } from '../memory/schema.js'
import {
  type Revision,
  type Operation,
  type Receipt,
  checked,
  idSchema,
  operationSchema,
  streamSchema,
  SyncError,
} from './protocol.js'
import { atomic, blocked, head, materialize, parseRow, references } from './store.js'

export function sequence(db: DatabaseSync, stream: string): number {
  const row = preparedSql(db).get`INSERT INTO sync_streams(stream,epoch,cursor_key,sequence)
    VALUES(${stream},${randomUUID()},randomblob(32),1) ON CONFLICT(stream) DO UPDATE SET sequence=sequence+1
    RETURNING sequence`
  return Number(row!.sequence)
}

// Merge disjoint fields only from a shared canonical revision.
function merge(base: Revision, current: Revision, op: Operation): Operation | undefined {
  const before = new Map(Object.entries(base.payload))
  const now = new Map(Object.entries(current.payload))
  const incoming = new Map(Object.entries(op.payload))
  const result = new Map(now)
  for (const key of new Set([...before.keys(), ...now.keys(), ...incoming.keys()])) {
    if (isDeepStrictEqual(before.get(key), incoming.get(key))) continue
    if (
      !isDeepStrictEqual(now.get(key), before.get(key)) &&
      !isDeepStrictEqual(now.get(key), incoming.get(key))
    ) {
      if (key !== 'reason') return
    }
    if (incoming.has(key)) result.set(key, incoming.get(key))
    else result.delete(key)
  }
  return operationSchema.safeParse({ ...op, payload: Object.fromEntries(result) }).data
}

function policyError(
  db: DatabaseSync,
  stream: string,
  op: Operation,
  owner: boolean,
  allowArchive = false,
): string | undefined {
  const p = op.payload
  if ('redacted_text' in p) return
  if ('body' in p) {
    if (!allowArchive && isConsolidatedArchive(p)) return 'reserved_consolidation'
    if (
      !owner &&
      (p.locked || p.pinned || p.verification || !['unverified', 'inferred', 'outdated'].includes(p.status))
    )
      return 'untrusted_claim'
    if (isRecursive(db, stream, p.body)) return 'recursive_context'
    for (const edge of p.edges ?? []) {
      const target = head(db, stream, edge.target)
      if (
        edge.target === op.entity_id ||
        !target ||
        (target.kind === 'memory' && isConsolidatedArchive(target.payload))
      )
        return 'missing_edge'
    }
  } else if (p.project_id && stream !== 'project:' + p.project_id) return 'wrong_project'
  if (references(p).some((ref) => blocked(db, stream, ref))) return 'deleted_reference'
  for (const source of evidenceIds(p)) {
    const message = head(db, stream, source)
    if (message?.kind !== 'message') return 'missing_evidence'
    if (
      db
        .prepare('SELECT 1 FROM sync_heads WHERE stream=? AND entity_id=? AND conflicted=1')
        .get(stream, source)
    ) {
      return 'conflicted_evidence'
    }
    if (isRecursive(db, stream, message.payload.redacted_text)) return 'recursive_context'
    if (
      'body' in p &&
      p.evidence.some(
        (e) =>
          e.message_id === source &&
          e.conversation_id &&
          e.conversation_id !== message.payload.conversation_id,
      )
    )
      return 'wrong_conversation'
  }
}

function attempt(
  db: DatabaseSync,
  stream: string,
  op: Operation,
  author: string,
  owner: boolean,
  resolved: string | null,
  allowArchive = false,
): Receipt {
  const { entity_id: id, op_id, base_rev } = op
  const reject = (code: string): Receipt => ({ op_id, outcome: 'rejected', code })
  if (blocked(db, stream, id)) return reject('deleted')
  const current = head(db, stream, id)
  const kind = op.type === 'message.put' ? 'message' : op.type === 'handoff.save' ? 'handoff' : 'memory'
  if (current && kind !== current.kind) return reject('kind_mismatch')
  if (current?.kind === 'memory' && isConsolidatedArchive(current.payload)) return reject('consolidated')
  if (
    resolved &&
    (current?.revision !== base_rev ||
      !db
        .prepare(
          'SELECT 1 FROM sync_conflicts WHERE stream=? AND conflict_id=? AND entity_id=? AND resolved_rev IS NULL',
        )
        .get(stream, resolved, id))
  )
    return reject('stale_resolution')
  if (current?.kind === 'memory' && !owner && current.payload.locked) return reject('locked')
  const fail = policyError(db, stream, op, owner, allowArchive)
  if (fail) return reject(fail)
  if (op.type === 'memory.create' && !resolved) {
    const match = consolidate(db, stream, op, owner, current)
    if (match) {
      const { row, payload } = match
      if (match.full) return reject('evidence_limit')
      const result: Receipt = payload
        ? attempt(
            db,
            stream,
            { type: 'memory.update', op_id, entity_id: row.entity_id, base_rev: row.revision, payload },
            author,
            owner,
            null,
          )
        : { op_id, outcome: 'duplicate', revision: row.revision, server_seq: row.server_seq }
      return id === row.entity_id ? result : { ...result, canonical_id: row.entity_id }
    }
  }
  let conflict = false
  let change = op
  if (current && !resolved) {
    const previous = current.payload
    if (op.type === 'message.put' && 'redacted_text' in previous) {
      if (!sameHistoryIdentity(previous, op.payload)) return reject('identity_mismatch')
      const payload = reconcileHistoryMessage(previous, op.payload)
      if (!owner && author !== current.author) conflict = true
      if (payload === previous)
        return {
          op_id,
          outcome: 'duplicate',
          revision: current.revision,
          server_seq: current.server_seq,
        }
      change = { ...op, payload }
    }
    if (isDeepStrictEqual(previous, op.payload))
      return {
        op_id,
        outcome: 'duplicate',
        revision: current.revision,
        server_seq: current.server_seq,
      }
    if (
      'body' in previous &&
      !owner &&
      (previous.pinned ||
        previous.verification ||
        ['verified', 'observed', 'user_stated', 'conflicted'].includes(previous.status))
    )
      conflict = true
    if (base_rev === null) conflict = true
    else if (current.revision !== base_rev) {
      // A device can continue its open message variant without replacing the canonical revision.
      const row = db
        .prepare(
          `SELECT r.* FROM sync_revisions r
        LEFT JOIN sync_conflicts c USING(stream,conflict_id)
        WHERE r.stream=? AND r.entity_id=? AND r.revision=?
        AND (r.conflict_id IS NULL OR (
          r.kind='message' AND r.author=? AND c.variant_rev=r.revision AND c.resolved_rev IS NULL
        ))`,
        )
        .get(stream, id, base_rev, kind === 'message' ? author : null)
      if (!row) return reject('invalid_base')
      const combined = kind === 'message' ? undefined : merge(parseRow(row), current, op)
      if (combined && !policyError(db, stream, combined, owner)) change = combined
      else conflict = true
    }
    if (
      db.prepare('SELECT 1 FROM sync_heads WHERE stream=? AND entity_id=? AND conflicted=1').get(stream, id)
    ) {
      conflict = true
      const variant = db
        .prepare(
          `SELECT r.revision,r.server_seq,r.conflict_id FROM sync_revisions r
        JOIN sync_conflicts c USING(stream,conflict_id)
        WHERE r.stream=? AND r.entity_id=? AND c.resolved_rev IS NULL AND r.payload=?`,
        )
        .get(stream, id, JSON.stringify(op.payload))
      if (variant)
        return {
          op_id,
          outcome: 'conflict',
          revision: Number(variant.revision),
          server_seq: Number(variant.server_seq),
          conflict_id: String(variant.conflict_id),
        }
    }
  } else if (!current && base_rev !== null) return reject('invalid_base')
  const next = preparedSql(db).get`SELECT coalesce(max(revision),0)+1 AS rev
    FROM sync_revisions WHERE stream=${stream} AND entity_id=${id}`
  const revision = Number(next!.rev)
  const server_seq = sequence(db, stream)
  const conflict_id = conflict ? randomUUID() : null
  materialize(db, stream, {
    entity_id: id,
    revision,
    kind,
    payload: conflict ? op.payload : change.payload,
    author,
    parent_rev: current?.revision ?? null,
    base_rev,
    server_seq,
    conflict_id,
    resolved_id: resolved,
    created_at: new Date().toISOString(),
  } as Revision)
  return conflict_id
    ? { op_id, outcome: 'conflict', conflict_id, revision, server_seq }
    : { op_id, outcome: 'applied', revision, server_seq }
}

export function record(
  db: DatabaseSync,
  stream: string,
  op: Operation,
  author: string,
  owner = false,
  resolved: string | null = null,
): Receipt {
  const digest = createHash('sha256')
    .update(JSON.stringify([op, owner, resolved]))
    .digest('hex')
  const sql = preparedSql(db)
  const previous = sql.get`SELECT * FROM sync_receipts WHERE stream=${stream} AND op_id=${op.op_id}`
  if (previous) {
    if (previous.digest !== digest || previous.author !== author) {
      return { op_id: op.op_id, outcome: 'rejected', code: 'op_id_reused' }
    }
    return JSON.parse(String(previous.result)) as Receipt
  }
  const receipt = attempt(db, stream, op, author, owner, resolved)
  sql.run`INSERT INTO sync_receipts(stream,op_id,author,digest,result)
    VALUES(${stream},${op.op_id},${author},${digest},${JSON.stringify(receipt)})`
  return receipt
}

export function applyOwner(db: DatabaseSync, stream: string, operation: unknown, ownerId = 'owner'): Receipt {
  return atomic(db, () =>
    record(
      db,
      checked(streamSchema, stream),
      checked(operationSchema, operation),
      checked(idSchema, ownerId),
      true,
    ),
  )
}

export function reviseConsolidated(db: DatabaseSync, stream: string, row: Fact, payload: Memory) {
  const op = checked(operationSchema, {
    op_id: randomUUID(),
    type: 'memory.update',
    entity_id: row.entity_id,
    base_rev: row.revision,
    payload,
  })
  const receipt = attempt(db, stream, op, row.author, row.author === 'owner', null, true)
  if (receipt.outcome !== 'applied') throw new SyncError(409, receipt.code ?? 'consolidation_conflict')
}

export function applyDevice(db: DatabaseSync, stream: string, operation: unknown, device: string): Receipt {
  return atomic(db, () =>
    record(db, checked(streamSchema, stream), checked(operationSchema, operation), checked(idSchema, device)),
  )
}

export function resolve(
  db: DatabaseSync,
  stream: string,
  conflictId: string,
  body: unknown,
  ownerId = 'owner',
): Receipt {
  checked(streamSchema, stream)
  checked(idSchema, conflictId)
  const input = checked(resolutionSchema, body)
  return atomic(db, () => {
    const row = db
      .prepare('SELECT entity_id FROM sync_conflicts WHERE stream=? AND conflict_id=?')
      .get(stream, conflictId)
    if (!row) throw new SyncError(404, 'unknown_conflict')
    const type =
      'body' in input.payload ? 'memory.update' : 'goal' in input.payload ? 'handoff.save' : 'message.put'
    const op = checked(operationSchema, { ...input, type, entity_id: row.entity_id })
    return record(db, stream, op, checked(idSchema, ownerId), true, conflictId)
  })
}
