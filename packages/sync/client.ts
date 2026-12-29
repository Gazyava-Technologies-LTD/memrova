import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { reconcileHistoryMessage, type HistoryMessage } from '../adapters/schema.js'
import { messageSchema } from '../database/messages.js'
import { cacheSchema, syncSchema } from './schema.js'
import {
  type Operation,
  type Pull,
  type Push,
  SyncError,
  checked,
  operationSchema,
  pullResult,
  pushResult,
  streamSchema,
} from './protocol.js'
import { atomic, blocked, head, materialize, parseRow, projectMessage, references } from './store.js'

export interface Transport {
  pull(query: Pull): Promise<unknown>
  push(body: Push): Promise<unknown>
}

export function initializeCache(db: DatabaseSync): void {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
  atomic(db, () => db.exec(messageSchema + syncSchema + cacheSchema))
}

export function enqueue(db: DatabaseSync, stream: string, operation: unknown): boolean {
  const op = checked(operationSchema, operation)
  checked(streamSchema, stream)
  return atomic(db, () => {
    if ([op.entity_id, ...references(op.payload)].some((id) => blocked(db, stream, id))) return false
    const raw = JSON.stringify(op)
    const prior = db.prepare('SELECT operation FROM outbox WHERE stream=? AND op_id=?').get(stream, op.op_id)
    if (prior) {
      if (prior.operation !== raw) throw new SyncError(409, 'op_id_reused')
      return true
    }
    db.prepare('INSERT INTO outbox(stream,op_id,entity_id,operation) VALUES(?,?,?,?)').run(
      stream,
      op.op_id,
      op.entity_id,
      raw,
    )
    if (op.type === 'message.put') projectMessage(db, stream, op.payload)
    return true
  })
}

export function enqueueMessage(db: DatabaseSync, stream: string, message: HistoryMessage): boolean {
  return atomic(db, () => {
    if (blocked(db, stream, message.id)) return false
    const row = db.prepare('SELECT payload FROM messages WHERE stream=? AND id=?').get(stream, message.id)
    const existing: HistoryMessage | undefined = row && JSON.parse(String(row.payload))
    const next = existing ? reconcileHistoryMessage(existing, message) : message
    if (next === existing) return true
    // Chain corrections captured before the first upload. If the server has a
    // different ancestor or author it preserves the variant as a conflict.
    const queued = db
      .prepare(
        `SELECT operation FROM outbox WHERE stream=? AND entity_id=?
        AND state='pending' ORDER BY rowid DESC LIMIT 1`,
      )
      .get(stream, message.id)
    const previous = queued && decode(String(queued.operation))
    const base = previous?.type === 'message.put' ? (previous.base_rev ?? 0) + 1 : null
    return enqueue(db, stream, {
      type: 'message.put',
      entity_id: message.id,
      op_id: randomUUID(),
      base_rev: base ?? head(db, stream, message.id)?.revision ?? null,
      payload: next,
    })
  })
}

function checkpoint(db: DatabaseSync, stream: string) {
  const row = db.prepare('SELECT epoch,cursor,barrier FROM sync_cursors WHERE stream=?').get(stream)
  return row
    ? { epoch: String(row.epoch), cursor: String(row.cursor), barrier: String(row.barrier) }
    : undefined
}

function decode(value: string) {
  let operation: unknown
  try {
    operation = JSON.parse(value)
  } catch {
    return
  }
  return operationSchema.safeParse(operation).data
}

function clearProjection(db: DatabaseSync, stream: string): void {
  // Retain every unacknowledged operation and deny-list entry across a server restore.
  for (const table of ['messages', 'sync_heads', 'sync_revisions', 'sync_conflicts', 'sync_sources']) {
    db.prepare(`DELETE FROM ${table} WHERE stream=?`).run(stream)
  }
  db.prepare('UPDATE sync_tombstones SET server_seq=-rowid WHERE stream=?').run(stream)
  for (const row of db
    .prepare("SELECT operation FROM outbox WHERE stream=? AND state='pending' ORDER BY rowid")
    .all(stream)) {
    const op = decode(String(row.operation))
    if (op?.type === 'message.put') projectMessage(db, stream, op.payload)
  }
}

async function catchUp(db: DatabaseSync, stream: string, transport: Transport) {
  let reset = false
  for (;;) {
    const last = checkpoint(db, stream)
    const query: Pull = !last || reset ? { stream } : { stream, epoch: last.epoch, cursor: last.cursor }
    let response: unknown
    try {
      response = await transport.pull(query)
    } catch (error) {
      if (
        last &&
        !reset &&
        error instanceof SyncError &&
        ['epoch_mismatch', 'cursor_mismatch'].includes(error.code)
      ) {
        reset = true
        continue
      }
      throw error
    }
    const page = checked(pullResult, response)
    if (
      page.stream !== stream ||
      (query.epoch && page.epoch !== query.epoch) ||
      (page.more && page.cursor === query.cursor)
    )
      throw new SyncError(409, 'wrong_page')
    atomic(db, () => {
      if (checkpoint(db, stream)?.cursor !== last?.cursor) throw new SyncError(409, 'concurrent_sync')
      if (reset || (!last && db.prepare('SELECT 1 FROM sync_revisions WHERE stream=? LIMIT 1').get(stream))) {
        clearProjection(db, stream)
      }
      const bySequence = db.prepare('SELECT * FROM sync_revisions WHERE stream=? AND server_seq=?')
      for (const event of page.events) {
        if (event.kind !== 'deleted') {
          const existing = bySequence.get(stream, event.server_seq)
          if (existing) {
            if (!isDeepStrictEqual(parseRow(existing), event)) throw new SyncError(409, 'revision_mismatch')
            continue
          }
        }
        materialize(db, stream, event, true)
      }
      db.prepare(
        `INSERT INTO sync_cursors(stream,epoch,cursor,barrier,synced_at) VALUES(?,?,?,?,?)
        ON CONFLICT(stream) DO UPDATE SET epoch=excluded.epoch,cursor=excluded.cursor,
          barrier=excluded.barrier,synced_at=excluded.synced_at`,
      ).run(stream, page.epoch, page.cursor, page.barrier, new Date().toISOString())
    })
    reset = false
    if (!page.more) return page
  }
}

function pendingBatch(db: DatabaseSync, stream: string) {
  const rows = db
    .prepare(
      `SELECT op_id,entity_id,operation FROM outbox WHERE stream=? AND state='pending'
    ORDER BY rowid`,
    )
    .iterate(stream)
  const incompatible: string[] = []
  const ops: Operation[] = []
  let size = 0
  for (const row of rows) {
    const op = decode(String(row.operation))
    if (!op || op.op_id !== row.op_id || op.entity_id !== row.entity_id) {
      incompatible.push(String(row.op_id))
      continue
    }
    size += Buffer.byteLength(String(row.operation))
    if (size > 512 * 1024 && ops.length) break
    ops.push(op)
    if (ops.length === 64) break
  }
  if (incompatible.length)
    atomic(db, () => {
      const quarantine = db.prepare(
        "UPDATE outbox SET state='rejected',error_code='invalid_sync_data' WHERE stream=? AND op_id=?",
      )
      for (const id of incompatible) quarantine.run(stream, id)
    })
  return ops
}

export function queueStatus(db: DatabaseSync, stream: string) {
  const count = (table: string, condition: string) =>
    Number(db.prepare(`SELECT count(*) n FROM ${table} WHERE stream=? AND ${condition}`).get(stream)!.n)
  return {
    pending: count('outbox', "state='pending'"),
    rejected: count('outbox', "state='rejected'"),
    conflicts: count('sync_conflicts', 'resolved_rev IS NULL'),
  }
}

export async function sync(db: DatabaseSync, stream: string, transport: Transport) {
  checked(streamSchema, stream)
  if (db.prepare('SELECT 1 FROM sync_streams WHERE stream=?').get(stream)) {
    throw new SyncError(409, 'local_stream')
  }
  let applied = 0
  let retries = 0
  for (;;) {
    const page = await catchUp(db, stream, transport)
    const operations = pendingBatch(db, stream)
    if (!operations.length) return { applied, ...queueStatus(db, stream) }
    atomic(db, () => {
      const touch = db.prepare('UPDATE outbox SET attempts=attempts+1 WHERE stream=? AND op_id=?')
      for (const op of operations) touch.run(stream, op.op_id)
    })
    let raw: unknown
    try {
      raw = await transport.push({ stream, epoch: page.epoch, barrier: page.barrier, operations })
    } catch (error) {
      if (
        error instanceof SyncError &&
        ['pull_deletions_first', 'epoch_mismatch'].includes(error.code) &&
        retries++ < 2
      )
        continue
      throw error
    }
    const response = checked(pushResult, raw)
    const { results } = response
    if (
      response.stream !== stream ||
      response.epoch !== page.epoch ||
      results.length !== operations.length ||
      results.some((r, i) => r.op_id !== operations[i].op_id)
    ) {
      throw new SyncError(409, 'invalid_ack')
    }
    atomic(db, () => {
      const ack = db.prepare('DELETE FROM outbox WHERE stream=? AND op_id=?')
      const reject = db.prepare("UPDATE outbox SET state='rejected',error_code=? WHERE stream=? AND op_id=?")
      for (const [i, r] of results.entries()) {
        const op = operations[i]
        if (r.outcome === 'retry') continue
        if (r.outcome === 'rejected') reject.run(r.code ?? 'rejected', stream, r.op_id)
        else {
          ack.run(stream, r.op_id)
          if (r.outcome === 'applied') applied++
        }
        if (op.type === 'message.put' && ['rejected', 'conflict', 'duplicate'].includes(r.outcome)) {
          const current = head(db, stream, op.entity_id)
          if (current?.kind === 'message') projectMessage(db, stream, current.payload)
          else db.prepare('DELETE FROM messages WHERE stream=? AND id=?').run(stream, op.entity_id)
        }
      }
    })
    if (results.some((r) => r.outcome === 'retry')) throw new SyncError(503, 'retry_requested')
    // A push ACK is not a pull cursor. Always reconcile the accepted changes via pull.
  }
}

export function retryDelay(attempt: number, status: number, retryAfter?: string): number | undefined {
  if (status === 429 && retryAfter) {
    const ms = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
    if (Number.isFinite(ms)) return Math.max(0, ms)
  }
  if (![0, 408, 429].includes(status) && status < 500) return
  const cap = Math.min(60_000, 1000 * 2 ** Math.max(0, attempt))
  return Math.round(cap * (0.5 + Math.random() / 2))
}
