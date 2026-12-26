import { createHmac, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { type Event, checked, idSchema, pullSchema, pushSchema, streamSchema, SyncError } from './protocol.js'
import { atomic, blocked, materialize, parseRow } from './store.js'
import { record, sequence } from './write.js'

function streamState(db: DatabaseSync, stream: string, epoch?: string) {
  db.prepare('INSERT OR IGNORE INTO sync_streams(stream,epoch,cursor_key) VALUES(?,?,randomblob(32))').run(
    stream,
    randomUUID(),
  )
  const row = db.prepare('SELECT * FROM sync_streams WHERE stream=?').get(stream)!
  if (epoch && row.epoch !== epoch) throw new SyncError(409, 'epoch_mismatch')
  const last = db
    .prepare('SELECT coalesce(max(server_seq),0) AS seq FROM sync_tombstones WHERE stream=?')
    .get(stream)
  const deleted = Number(last!.seq)
  const sign = (raw: string) =>
    createHmac('sha256', row.cursor_key as Uint8Array)
      .update(JSON.stringify([stream, row.epoch, raw]))
      .digest('base64url')
  return {
    epoch: String(row.epoch),
    deleted,
    barrier: sign('deletions:' + deleted),
    cursor(seq: number, tombstone: number) {
      const pos = Buffer.from(JSON.stringify([seq, tombstone])).toString('base64url')
      return pos + sign(pos)
    },
    position(cursor?: string): [number, number] {
      if (!cursor) return [0, 0]
      const pos = cursor.slice(0, -43)
      if (sign(pos) !== cursor.slice(-43)) throw new SyncError(409, 'cursor_mismatch')
      return JSON.parse(Buffer.from(pos, 'base64url').toString('utf8'))
    },
  }
}

export function push(db: DatabaseSync, deviceId: string, input: unknown) {
  const batch = checked(pushSchema, input)
  checked(idSchema, deviceId)
  const { stream, epoch, operations } = batch
  if (db.isTransaction) throw new SyncError(503, 'commit_required')
  if (new Set(operations.map((op) => op.op_id)).size !== operations.length) {
    throw new SyncError(400, 'duplicate_op_id')
  }
  return atomic(db, () => {
    const state = streamState(db, stream, epoch)
    if (batch.barrier !== state.barrier) throw new SyncError(409, 'pull_deletions_first')
    const results = operations.map((op) => record(db, stream, op, deviceId))
    return { stream, epoch, results }
  })
}

export function pull(db: DatabaseSync, input: unknown) {
  const query = checked(pullSchema, input)
  const { stream } = query
  return atomic(db, () => {
    const state = streamState(db, stream, query.epoch)
    let [seq, tombstone] = state.position(query.cursor)
    const events: Event[] = []
    let more = false
    // Separate tombstone pages let the client purge its outbox even when millions of events behind.
    if (tombstone < state.deleted) {
      const rows = db
        .prepare(
          `SELECT entity_id,server_seq,deleted_at FROM sync_tombstones
        WHERE stream=? AND server_seq>? ORDER BY server_seq LIMIT 64`,
        )
        .all(stream, tombstone)
      for (const row of rows) {
        tombstone = Number(row.server_seq)
        events.push({
          kind: 'deleted',
          entity_id: String(row.entity_id),
          server_seq: tombstone,
          deleted_at: String(row.deleted_at),
        })
      }
      more = true
    } else {
      const rows = db
        .prepare(
          `SELECT * FROM sync_revisions WHERE stream=? AND server_seq>?
        ORDER BY server_seq LIMIT 65`,
        )
        .iterate(stream, seq)
      let bytes = 0
      for (const row of rows) {
        bytes += Buffer.byteLength(String(row.payload))
        if (events.length === 64 || (events.length > 0 && bytes > 512 * 1024)) {
          more = true
          break
        }
        seq = Number(row.server_seq)
        events.push(parseRow(row))
      }
    }
    const cursor = state.cursor(seq, tombstone)
    return { stream, epoch: state.epoch, cursor, barrier: state.barrier, events, more }
  })
}

export function previewDeletion(db: DatabaseSync, stream: string, id: string): string[] {
  checked(streamSchema, stream)
  checked(idSchema, id)
  if (blocked(db, stream, id)) return []
  // A derived revision can quote the source. Conservatively remove the derivative
  // until it can be rebuilt from independent evidence.
  const refs = db.prepare(
    'SELECT entity_id FROM sync_sources WHERE stream=? AND source_id=? ORDER BY entity_id',
  )
  const ids = new Set([id])
  for (const source of ids) {
    for (const row of refs.all(stream, source)) ids.add(String(row.entity_id))
  }
  return [...ids].reverse()
}

export function deleteEntity(db: DatabaseSync, stream: string, id: string, ownerId = 'owner') {
  checked(idSchema, ownerId)
  return atomic(db, () => {
    const entity_ids = previewDeletion(db, stream, id)
    for (const entity_id of entity_ids) {
      materialize(db, stream, {
        kind: 'deleted',
        entity_id,
        server_seq: sequence(db, stream),
        deleted_at: new Date().toISOString(),
      })
    }
    return { stream, deleted: entity_ids.length, entity_ids }
  })
}

export function deletionJournal(db: DatabaseSync, stream: string) {
  checked(streamSchema, stream)
  const ids = db
    .prepare('SELECT entity_id FROM sync_tombstones WHERE stream=? ORDER BY server_seq')
    .all(stream)
    .map((row) => String(row.entity_id))
  return { stream, ids }
}

// Invoke on a quarantined copy, with the current journal from the separately trusted source.
export function reconcileRestore(db: DatabaseSync, stream: string, trustedJournal: unknown) {
  const parsed = z.strictObject({ stream: streamSchema, ids: z.array(idSchema) }).safeParse(trustedJournal)
  if (!parsed.success || parsed.data.stream !== stream) throw new SyncError(409, 'journal_required')
  return atomic(db, () => {
    const ids = new Set(parsed.data.ids)
    if (deletionJournal(db, stream).ids.some((id) => !ids.has(id))) throw new SyncError(409, 'stale_journal')
    for (const id of ids) deleteEntity(db, stream, id)
    const epoch = randomUUID()
    db.prepare(
      `INSERT INTO sync_streams(stream,epoch,cursor_key) VALUES(?,?,randomblob(32))
      ON CONFLICT(stream) DO UPDATE SET epoch=excluded.epoch,cursor_key=excluded.cursor_key`,
    ).run(stream, epoch)
    return epoch
  })
}
