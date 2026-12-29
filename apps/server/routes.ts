import { syncRequests } from './sync-requests.js'
import { messageRoutes } from './messages.js'
import { graphRoutes } from './graph.js'
import { analytics } from './analytics.js'
import { storageHistory } from './storage-history.js'
import { scheduleConsolidation } from './scheduled-consolidation.js'
import { openapi } from '../../packages/core/openapi.js'
import {
  analyticsRequest,
  confirmDeletionRequest,
  contextRequest,
  conversationPageRequest,
  deletionRequest,
  deviceIdParams,
  entityIdParams,
  handoffsRequest,
  memoryUpdateParams,
  pageRequest,
  searchRequest,
  streamRequest,
} from '../../packages/core/http.js'
import { workers } from './workers.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import { statfsSync } from 'node:fs'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { connect, file, validProject } from '../../packages/database/index.js'
import { searchMessages } from '../../packages/database/messages.js'
import {
  SyncError,
  applyOwner,
  applyDevice,
  resolve,
  push,
  pull,
  deleteEntity,
  previewDeletion,
  operationSchema,
  streamSchema,
} from '../../packages/sync/index.js'
import { consolidateScheduledPage } from '../../packages/sync/consolidation.js'
import {
  localConcepts,
  prepareContext,
  searchMemories,
  getHandoffs,
  inspectContext,
  markDelivery,
} from '../../packages/memory/index.js'
import { verify } from './auth.js'

const target = z.object(streamRequest.shape)
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function routes(
  app: FastifyInstance,
  home: string,
  global: DatabaseSync,
  identity: (req: FastifyRequest) => string,
  owner: (req: FastifyRequest) => void,
  notify: (stream: string) => void,
  limit: (ip: string) => void,
  wake: (device: string) => void,
  clock: () => number,
  mirror?: () => void,
  consolidation?: { project: string; intervalMs?: number },
) {
  const open = new Map<string, DatabaseSync>()
  const diskHistory = storageHistory()
  app.addHook('preClose', () => diskHistory.close())
  app.addHook('onClose', async () => {
    for (const db of open.values()) db.close()
  })
  function database(stream: string) {
    if (stream === 'global') return global
    const id = stream.slice(8)
    if (!validProject.test(id) || !global.prepare('SELECT 1 FROM projects WHERE id=?').get(id))
      throw new SyncError(404, 'unknown_project')
    if (!open.has(id)) open.set(id, connect(file(home, id)).db)
    return open.get(id)!
  }
  workers(app, home, global, database, identity, owner)
  messageRoutes(app, database, global, limit, owner)
  graphRoutes(app, database, owner)
  function requireWriteSpace() {
    const { bavail, bsize } = statfsSync(home)
    if (bavail * bsize < 16 * 1024 * 1024) throw new SyncError(503, 'storage_reserve')
  }
  function write<T>(stream: string, fn: (db: DatabaseSync) => T) {
    requireWriteSpace()
    const db = database(stream)
    const result = fn(db)
    void diskHistory.observe(db, clock())
    notify(stream)
    return result
  }
  if (consolidation) {
    const stream = 'project:' + consolidation.project
    scheduleConsolidation(
      app,
      (after) => {
        requireWriteSpace()
        const db = database(stream)
        const result = consolidateScheduledPage(db, stream, after)
        if (result.archived) {
          void diskHistory.observe(db, clock())
          notify(stream)
        }
        return result.next_after
      },
      consolidation.intervalMs,
    )
  }
  app.get('/v1/analytics', async (req) => {
    owner(req)
    const { stream, source_branches } = analyticsRequest.parse(req.query)
    const db = database(stream)
    return analytics(db, stream, await diskHistory.observe(db, clock()), source_branches === '1')
  })
  app.get('/v1/openapi.json', async () => openapi())
  app.post('/v1/sync/push', async (req) => {
    const { stream } = target.parse(req.body)
    return write(stream, (db) => push(db, identity(req), req.body))
  })
  const commands = syncRequests(app, global, database, identity, owner, wake, clock)
  app.get('/v1/sync/pull', async (req, reply) => {
    const page = pull(database(target.parse(req.query).stream), req.query)
    if (req.headers['x-memrova-sync-requests'] === '1') {
      const request = commands.offer(identity(req), page)
      if (request) reply.header('x-memrova-sync-request', request)
    }
    return page
  })
  app.post('/v1/search', async (req) => {
    const { stream, ...scope } = searchRequest.parse(req.body)
    const db = database(stream)
    return {
      messages: scope.query ? searchMessages(db, scope.query, scope.limit, stream, scope.branch) : [],
      memories: searchMemories(db, stream, { ...scope, device: identity(req) }, localConcepts),
    }
  })
  app.post('/v1/context', async (req, reply) => {
    const { stream, ...scope } = contextRequest.parse(req.body)
    const db = database(stream)
    const packet = prepareContext(db, stream, { ...scope, device: identity(req) }, localConcepts)
    reply.raw.once('finish', () => {
      if (db.isOpen) markDelivery(db, packet.context_id, 'sent')
    })
    return packet
  })
  app.get('/v1/context/:id', async (req) => {
    const { id } = deviceIdParams.parse(req.params)
    const stream = streamRequest.parse(req.query).stream
    const result = inspectContext(database(stream), id)
    if (!result || result.stream !== stream) throw new SyncError(404, 'unknown_context')
    return result
  })
  app.get('/v1/handoffs', async (req) => {
    const { stream, ...scope } = handoffsRequest.parse(req.query)
    return getHandoffs(database(stream), stream, scope)
  })
  function save(req: FastifyRequest, type: string) {
    const { stream, ...fields } = z.record(z.string(), z.unknown()).parse(req.body)
    const op = operationSchema.parse({ ...fields, type })
    const name = streamSchema.parse(stream)
    const author = identity(req)
    return write(name, (db) =>
      author === 'owner' ? applyOwner(db, name, op) : applyDevice(db, name, op, author),
    )
  }
  app.post('/v1/handoffs', async (req) => save(req, 'handoff.save'))
  app.post('/v1/memories', async (req) => save(req, 'memory.create'))
  app.patch('/v1/memories/:id', async (req) => {
    const { id } = entityIdParams.parse(req.params)
    const { entity_id, base_rev } = memoryUpdateParams.parse(req.body)
    if (entity_id !== id || req.headers['if-match'] !== '"' + base_rev + '"')
      throw new SyncError(412, 'revision_required')
    return save(req, 'memory.update')
  })
  app.post('/v1/conflicts/:id/resolve', async (req) => {
    owner(req)
    const { id } = entityIdParams.parse(req.params)
    const { stream, ...op } = target.loose().parse(req.body)
    return write(stream, (db) => resolve(db, stream, id, op))
  })
  function deletionPreview(db: DatabaseSync, stream: string, entity_id: string) {
    const ids = previewDeletion(db, stream, entity_id)
    const boundary = db.prepare('SELECT sequence,epoch FROM sync_streams WHERE stream=?').get(stream)
    return { ids, confirmation: hash([stream, entity_id, ids, boundary]) }
  }
  app.post('/v1/deletions/preview', async (req) => {
    const { stream, entity_id } = deletionRequest.parse(req.body)
    return deletionPreview(database(stream), stream, entity_id)
  })
  app.post('/v1/deletions/confirm', async (req) => {
    owner(req)
    limit(req.ip)
    const { stream, entity_id, password, confirmation } = confirmDeletionRequest.parse(req.body)
    if (!(await verify(global, password))) throw new SyncError(401, 'unauthorized')
    const db = database(stream)
    if (deletionPreview(db, stream, entity_id).confirmation !== confirmation)
      throw new SyncError(409, 'preview_changed')
    const result = deleteEntity(db, stream, entity_id)
    // The local barrier remains authoritative even if independent storage is down.
    try {
      mirror?.()
    } catch {
      throw new SyncError(503, 'deletion_journal_pending')
    } finally {
      notify(stream)
    }
    return result
  })
  for (const route of ['/v1/conversations', '/v1/conversations/:id/messages', '/v1/memories/:id/versions']) {
    app.get(route, async (req) => {
      const versions = route.endsWith('/versions')
      const { stream, limit, cursor, branch } = versions
        ? { ...pageRequest.parse(req.query), branch: undefined }
        : conversationPageRequest.parse(req.query)
      const db = database(stream)
      const id = entityIdParams.partial().parse(req.params).id
      const queryKey = hash(branch === undefined ? [route, stream, id] : [route, stream, id, branch])
      const branchFilter =
        branch === undefined ? '' : " AND (nullif(payload->>'branch','') IS NULL OR payload->>'branch'=?)"
      const branchArgs = branch === undefined ? [] : [branch]
      let offset = 0
      if (cursor) {
        try {
          const obj = JSON.parse(Buffer.from(cursor, 'base64url').toString())
          if (obj.key !== queryKey) throw Error()
          offset = z.int().nonnegative().parse(obj.offset)
        } catch {
          throw new SyncError(400, 'invalid_cursor')
        }
      }
      const rows = !id
        ? db
            .prepare(
              `SELECT conversation_id,count(*) messages FROM messages WHERE stream=?${branchFilter}
              GROUP BY conversation_id ORDER BY conversation_id LIMIT ? OFFSET ?`,
            )
            .all(stream, ...branchArgs, limit + 1, offset)
        : db
            .prepare(
              versions
                ? "SELECT * FROM sync_revisions WHERE stream=? AND entity_id=? AND kind='memory' ORDER BY revision LIMIT ? OFFSET ?"
                : `SELECT * FROM messages WHERE stream=? AND conversation_id=?${branchFilter}
                ORDER BY seq,id LIMIT ? OFFSET ?`,
            )
            .all(stream, id, ...branchArgs, limit + 1, offset)
      return {
        items: rows
          .slice(0, limit)
          .map((r) => (r.payload ? { ...r, payload: JSON.parse(String(r.payload)) } : r)),
        cursor:
          rows.length > limit
            ? Buffer.from(JSON.stringify({ key: queryKey, offset: offset + limit })).toString('base64url')
            : null,
      }
    })
  }
  return commands
}
