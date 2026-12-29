import type { DatabaseSync } from 'node:sqlite'
import type { HistoryMessage } from '../adapters/schema.js'
import { evidenceIds, handoffSchema, memorySchema, type Handoff, type Memory } from '../memory/schema.js'
import { type Event, type Revision, SyncError } from './protocol.js'

const derivedPayload = memorySchema.or(handoffSchema)

export function atomic<T>(db: DatabaseSync, run: () => T): T {
  // A collector can include enqueue() in its own checkpoint transaction.
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT sync_write' : 'BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec(nested ? 'RELEASE sync_write' : 'COMMIT')
    return result
  } catch (error) {
    // SQLITE_FULL can roll the transaction back itself.
    if (db.isTransaction) db.exec(nested ? 'ROLLBACK TO sync_write; RELEASE sync_write' : 'ROLLBACK')
    throw error
  }
}

export function blocked(db: DatabaseSync, stream: string, id: string): boolean {
  return !!db.prepare('SELECT 1 FROM sync_tombstones WHERE stream=? AND entity_id=?').get(stream, id)
}

export function references(data: HistoryMessage | Memory | Handoff): string[] {
  if ('redacted_text' in data) return []
  return [
    ...new Set([
      ...evidenceIds(data),
      ...('body' in data ? (data.edges ?? []).map((edge) => edge.target) : []),
    ]),
  ]
}

export function parseRow(row: Record<string, unknown>): Revision {
  const { stream: _, ...fields } = row
  return { ...fields, payload: JSON.parse(String(row.payload)) } as Revision
}

export function head(db: DatabaseSync, stream: string, id: string): Revision | undefined {
  const row = db
    .prepare(
      `SELECT r.* FROM sync_heads h
    JOIN sync_revisions r USING(stream,entity_id,revision)
    WHERE h.stream=? AND h.entity_id=?`,
    )
    .get(stream, id)
  return row ? parseRow(row) : undefined
}

export function projectMessage(db: DatabaseSync, stream: string, m: HistoryMessage): void {
  db.prepare(
    `INSERT INTO messages(stream,id,conversation_id,seq,redacted_text,payload)
    VALUES(?,?,?,?,?,?) ON CONFLICT(stream,id) DO UPDATE SET
    conversation_id=excluded.conversation_id,seq=excluded.seq,
    redacted_text=excluded.redacted_text,payload=excluded.payload`,
  ).run(stream, m.id, m.conversation_id, m.seq, m.redacted_text, JSON.stringify(m))
}

export function materialize(db: DatabaseSync, stream: string, event: Event, client = false): void {
  const { entity_id: id, server_seq } = event
  if (event.kind === 'deleted') {
    db.prepare(
      `INSERT INTO sync_tombstones(stream,entity_id,server_seq,deleted_at)
      VALUES(?,?,?,?) ON CONFLICT(stream,entity_id) DO UPDATE SET
        server_seq=excluded.server_seq, deleted_at=excluded.deleted_at`,
    ).run(stream, id, server_seq, event.deleted_at)
    db.prepare('DELETE FROM messages WHERE stream=? AND id=?').run(stream, id)
    for (const table of ['sync_heads', 'sync_revisions', 'sync_conflicts', 'sync_sources']) {
      db.prepare(`DELETE FROM ${table} WHERE stream=? AND entity_id=?`).run(stream, id)
    }
    if (client) {
      db.prepare('DELETE FROM outbox WHERE stream=? AND entity_id=?').run(stream, id)
      // A local, never-sent derived operation has no server tombstone of its own.
      const remove = db.prepare('DELETE FROM outbox WHERE stream=? AND op_id=?')
      const derived = db.prepare(
        `SELECT op_id,operation FROM outbox WHERE stream=?
        AND CASE WHEN json_valid(operation) THEN json_extract(operation,'$.type') IS NOT 'message.put' END`,
      )
      for (const row of derived.all(stream)) {
        // A legacy operation can still carry a recognizable dependent payload.
        const { payload } = JSON.parse(String(row.operation)) ?? {}
        const parsed = derivedPayload.safeParse(payload)
        if (parsed.success && references(parsed.data).includes(id)) remove.run(stream, row.op_id)
      }
    }
    return
  }
  if (blocked(db, stream, id) || references(event.payload).some((ref) => blocked(db, stream, ref))) {
    throw new SyncError(409, 'deleted_reference')
  }
  const { revision, conflict_id, resolved_id } = event
  db.prepare(
    `INSERT INTO sync_revisions(
      stream,entity_id,revision,kind,payload,author,created_at,
      parent_rev,base_rev,server_seq,conflict_id,resolved_id
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    stream,
    id,
    revision,
    event.kind,
    JSON.stringify(event.payload),
    event.author,
    event.created_at,
    event.parent_rev,
    event.base_rev,
    server_seq,
    conflict_id,
    resolved_id,
  )
  const link = db.prepare('INSERT OR IGNORE INTO sync_sources(stream,source_id,entity_id) VALUES(?,?,?)')
  for (const ref of references(event.payload)) link.run(stream, ref, id)
  if (conflict_id) {
    db.prepare(
      `INSERT INTO sync_conflicts(stream,conflict_id,entity_id,current_rev,variant_rev)
      VALUES(?,?,?,?,?)`,
    ).run(stream, conflict_id, id, event.parent_rev, revision)
    db.prepare('UPDATE sync_heads SET conflicted=1 WHERE stream=? AND entity_id=?').run(stream, id)
    return
  }
  if (resolved_id) {
    db.prepare('UPDATE sync_conflicts SET resolved_rev=? WHERE stream=? AND conflict_id=?').run(
      revision,
      stream,
      resolved_id,
    )
  }
  db.prepare(
    `INSERT INTO sync_heads(stream,entity_id,revision,conflicted)
    SELECT ?,?,?,EXISTS(SELECT 1 FROM sync_conflicts WHERE stream=? AND entity_id=? AND resolved_rev IS NULL)
    ON CONFLICT(stream,entity_id) DO UPDATE SET revision=excluded.revision, conflicted=excluded.conflicted`,
  ).run(stream, id, revision, stream, id)
  if (event.kind === 'message') {
    if (event.payload.id !== id) throw new SyncError(400, 'message_id_mismatch')
    projectMessage(db, stream, event.payload)
  }
}
