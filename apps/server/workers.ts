import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { statfsSync } from 'node:fs'
import { indexPending, normalizeRemote } from '../../packages/memory/index.js'
import { SyncError } from '../../packages/sync/protocol.js'
import { bindingRequest, entityIdParams, jobRequest } from '../../packages/core/http.js'
import { createHash } from 'node:crypto'

export function workers(
  app: FastifyInstance,
  home: string,
  db: DatabaseSync,
  database: (stream: string) => DatabaseSync,
  identity: (req: FastifyRequest) => string,
  owner: (req: FastifyRequest) => void,
) {
  const read = db.prepare('SELECT * FROM jobs WHERE id=?')
  app.post('/v1/jobs', async (req) => {
    owner(req)
    const { id, stream, branch } = jobRequest.parse(req.body)
    database(stream)
    db.prepare("INSERT OR IGNORE INTO jobs(id,stream,branch,state) VALUES(?,?,?,'pending')").run(
      id,
      stream,
      branch,
    )
    const row = read.get(id)!
    if (row.stream !== stream || row.branch !== branch) throw new SyncError(409, 'job_id_reused')
    return row
  })
  app.get('/v1/jobs/:id', async (req) => {
    owner(req)
    const found = read.get(entityIdParams.parse(req.params).id)
    if (!found) throw new SyncError(404, 'unknown_job')
    return found
  })
  const timer = setInterval(() => {
    const row = db.prepare("SELECT * FROM jobs WHERE state='pending' ORDER BY rowid LIMIT 1").get()
    if (!row) return
    try {
      const space = statfsSync(home)
      if (space.bavail < space.blocks * 0.05) throw Error()
      const stream = String(row.stream)
      const count = indexPending(database(stream), stream, { branch: String(row.branch), limit: 25 })
      db.prepare('UPDATE jobs SET indexed=indexed+?,state=?,last_error=NULL WHERE id=?').run(
        count,
        count === 25 ? 'pending' : 'done',
        row.id,
      )
    } catch {
      db.prepare(
        "UPDATE jobs SET attempts=attempts+1,state=CASE WHEN attempts>=2 THEN 'failed' ELSE 'pending' END,last_error='index_unavailable' WHERE id=?",
      ).run(row.id)
    }
  }, 250)
  timer.unref()
  app.addHook('onClose', async () => clearInterval(timer))
  app.post('/v1/bindings', async (req) => {
    const { profile, project_id, root_hash, remote } = bindingRequest.parse(req.body)
    const device = identity(req)
    database('project:' + project_id)
    const key = remote && normalizeRemote(remote)
    if (remote && !key) throw new SyncError(400, 'unknown_remote')
    const remoteHash = key ? createHash('sha256').update(key).digest('hex') : null
    const other = db
      .prepare('SELECT project_id FROM bindings WHERE remote_hash=? AND project_id<>?')
      .get(remoteHash, project_id)
    if (other) throw new SyncError(409, 'ambiguous_project')
    db.prepare('INSERT OR IGNORE INTO bindings VALUES(?,?,?,?,?)').run(
      device,
      profile,
      root_hash,
      project_id,
      remoteHash,
    )
    const row = db
      .prepare('SELECT * FROM bindings WHERE device=? AND profile=? AND root_hash=?')
      .get(device, profile, root_hash)!
    if (row.project_id !== project_id || row.remote_hash !== remoteHash)
      throw new SyncError(409, 'binding_changed')
    return { project_id }
  })
}
