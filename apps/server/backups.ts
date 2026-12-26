import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { z } from 'zod'
import type { JournalMirror } from '../../packages/backup/mirror.js'
import { onlineBackup } from '../../packages/backup/online.js'
import { backupStatus } from '../../packages/core/http.js'
import { SyncError } from '../../packages/sync/protocol.js'

type Status = z.infer<typeof backupStatus>
type Kind = NonNullable<Status['kind']>

export function backups(
  app: FastifyInstance,
  home: string,
  owner: (request: FastifyRequest) => void,
  directory?: string,
  journal?: JournalMirror,
) {
  let status: Status = {
    state: directory ? 'idle' : 'disabled',
    kind: null,
    started_at: null,
    finished_at: null,
    latest: null,
  }
  let pending: Promise<void> | undefined
  let nextManual = 0
  let timer: NodeJS.Timeout | undefined
  let closing = false

  function schedule(failed = false) {
    if (closing || !directory) return
    const now = new Date()
    const next = new Date(now)
    next.setUTCHours(24, 0, 0, 0)
    const delay = failed ? 15 * 60000 : next.getTime() - now.getTime()
    timer = setTimeout(() => {
      if (pending) {
        void pending.then(() => {
          if (!closing) begin('daily')
        })
      } else begin('daily')
    }, delay)
    timer.unref()
  }

  function begin(kind: Kind) {
    if (!directory || !journal) throw new SyncError(409, 'backup_disabled')
    if (closing) throw new SyncError(503, 'server_closing')
    if (pending) return status
    if (kind === 'manual') {
      if (Date.now() < nextManual) throw new SyncError(429, 'backup_rate_limited')
      nextManual = Date.now() + 60000
    }
    status = { ...status, state: 'running', kind, started_at: new Date().toISOString(), finished_at: null }
    pending = onlineBackup(home, directory, journal, kind === 'daily')
      .then((result) => {
        status = backupStatus.parse({
          ...status,
          state: 'verified',
          latest: result,
          finished_at: new Date().toISOString(),
        })
      })
      .catch(() => {
        status = { ...status, state: 'failed', finished_at: new Date().toISOString() }
        console.error(
          'Online backup failed. Check space, directory access, archive integrity and journal health.',
        )
      })
      .finally(() => {
        pending = undefined
        if (kind === 'daily')
          schedule(
            status.state === 'failed' ||
              status.started_at?.slice(0, 10) !== new Date().toISOString().slice(0, 10),
          )
      })
    return status
  }
  app.get('/v1/backups', async (req) => {
    owner(req)
    return status
  })
  app.post('/v1/backups', async (req) => {
    owner(req)
    if (req.body !== undefined) throw new SyncError(400, 'unexpected_body')
    return begin('manual')
  })
  app.addHook('onListen', async () => {
    if (directory) begin('daily')
  })
  app.addHook('preClose', async () => {
    closing = true
    clearTimeout(timer)
    await pending
  })
  return () => {
    try {
      return begin('manual').kind === 'manual'
        ? 'Backup job running. Check the server for the verified result.'
        : 'Scheduled backup in progress.'
    } catch {
      return 'Backup unavailable. Check the server.'
    }
  }
}
