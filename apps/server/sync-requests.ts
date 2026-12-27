import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import { deviceIdParams } from '../../packages/core/http.js'
import { syncAck, syncStatus } from '../../packages/core/sync-request.js'
import { transaction } from '../../packages/database/index.js'
import { pull, SyncError } from '../../packages/sync/index.js'

const lifetime = 300_000
const iso = (time: number) => new Date(time).toISOString()

export function syncRequests(
  app: FastifyInstance,
  db: DatabaseSync,
  database: (stream: string) => DatabaseSync,
  identity: (req: FastifyRequest) => string,
  owner: (req: FastifyRequest) => void,
  wake: (device: string) => void,
  clock: () => number,
) {
  // At most one active request per device. Restoring a snapshot removes the owner
  // and outstanding commands before a new owner can use the server.
  db.exec(`CREATE TABLE IF NOT EXISTS device_sync_requests (
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL DEFAULT 1 REFERENCES owner(id) ON DELETE CASCADE,
    id TEXT NOT NULL, created INTEGER NOT NULL, acknowledged INTEGER,
    stream TEXT, epoch TEXT, cursor TEXT, rejected INTEGER, conflicts INTEGER
  ) STRICT`)
  const read = db.prepare(`SELECT d.revoked_at, r.* FROM devices d
    LEFT JOIN device_sync_requests r ON d.id=r.device WHERE d.id=?`)
  function status(device: string) {
    const row = read.get(device)
    if (!row) throw new SyncError(404, 'unknown_device')
    if (row.id === null) return null
    const created = Number(row.created)
    const done = row.acknowledged !== null
    return syncStatus.parse({
      id: row.id,
      state: done
        ? 'acknowledged'
        : row.revoked_at
          ? 'revoked'
          : clock() >= created + lifetime
            ? 'expired'
            : 'pending',
      requested_at: iso(created),
      expires_at: iso(created + lifetime),
      acknowledged_at: done ? iso(Number(row.acknowledged)) : null,
      stream: done ? row.stream : null,
      rejected: row.rejected,
      conflicts: row.conflicts,
    })
  }
  function queue(device: string) {
    const previous = status(device)
    if (read.get(device)?.revoked_at) throw new SyncError(409, 'revoked_device')
    if (previous?.state === 'pending') return previous
    db.prepare(`INSERT OR REPLACE INTO device_sync_requests(device,id,created) VALUES(?,?,?)`).run(
      device,
      randomUUID(),
      clock(),
    )
    return status(device)!
  }
  app.get('/v1/devices/:id/sync', async (req) => {
    owner(req)
    return status(deviceIdParams.parse(req.params).id)
  })
  app.post('/v1/devices/:id/sync', async (req) => {
    owner(req)
    if (req.body !== undefined) throw new SyncError(400, 'unexpected_body')
    const { id } = deviceIdParams.parse(req.params)
    const result = queue(id)
    wake(id)
    return result
  })

  const pending = db.prepare(`SELECT id FROM device_sync_requests r
      WHERE r.device=? AND r.acknowledged IS NULL AND r.created>?
        AND EXISTS(SELECT 1 FROM bindings b WHERE b.device=r.device AND b.project_id=?)`)
  function offer(device: string, page: ReturnType<typeof pull>) {
    if (page.more || !page.stream.startsWith('project:') || device === 'owner') return
    const row = pending.get(device, clock() - lifetime, page.stream.slice(8))
    if (!row) return
    db.prepare(`UPDATE device_sync_requests SET stream=?,epoch=?,cursor=? WHERE device=?`).run(
      page.stream,
      page.epoch,
      page.cursor,
      device,
    )
    return String(row.id)
  }
  app.post('/v1/sync/ack', async (req) => {
    const device = identity(req)
    if (device === 'owner') throw new SyncError(403, 'device_required')
    const ack = syncAck.parse(req.body)
    const row = read.get(device)
    if (!row || row.id !== ack.id) throw new SyncError(404, 'unknown_sync_request')
    if (row.stream !== ack.stream || row.epoch !== ack.epoch || row.cursor !== ack.cursor)
      throw new SyncError(409, 'sync_evidence_changed')
    if (row.acknowledged !== null) {
      if (row.rejected !== ack.rejected || row.conflicts !== ack.conflicts)
        throw new SyncError(409, 'sync_evidence_changed')
      return { ok: true }
    }
    const now = clock()
    if (Number(row.created) + lifetime <= now) throw new SyncError(409, 'sync_request_expired')
    // A concurrent write or deletion between pull and acknowledgement requires
    // another reconciliation. No await between the two DB checks and the write.
    const { stream, epoch, cursor } = ack
    const check = pull(database(stream), { stream, epoch, cursor })
    if (check.more || check.events.length) throw new SyncError(409, 'sync_evidence_changed')
    db.prepare(`UPDATE device_sync_requests SET acknowledged=?,rejected=?,conflicts=? WHERE device=?`).run(
      now,
      ack.rejected,
      ack.conflicts,
      device,
    )
    return { ok: true }
  })

  function telegram(request: boolean) {
    const devices = db.prepare('SELECT id FROM devices WHERE revoked_at IS NULL LIMIT 101').all()
    if (devices.length > 100) return 'More than 100 devices. Use the Devices panel.'
    if (!devices.length) return 'No authorized devices.'
    if (request) {
      transaction(db, () => {
        for (const device of devices) queue(String(device.id))
      })
      for (const device of devices) wake(String(device.id))
    }
    let waiting = 0,
      acknowledged = 0,
      attention = 0,
      expired = 0
    for (const device of devices) {
      const current = status(String(device.id))
      if (current?.state === 'pending') waiting++
      if (current?.state === 'expired') expired++
      if (current?.state === 'acknowledged') {
        acknowledged++
        if (current.rejected || current.conflicts) attention++
      }
    }
    return [
      'Latest sync requests for authorized devices.',
      'Waiting: ' + waiting,
      'Acknowledged: ' + acknowledged,
      'With rejected operations or conflicts: ' + attention,
      'Expired: ' + expired,
      'Use /sync_status to check again.',
    ].join('\n')
  }
  return { offer, telegram }
}
