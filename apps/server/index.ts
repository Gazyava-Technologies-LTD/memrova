import { drainPreconnections } from './drain.js'
import { appearanceRoutes } from './appearance.js'
import { backups } from './backups.js'
import { onlineDirectory } from '../../packages/backup/online.js'
import { mirrorJournal, type JournalMirror } from '../../packages/backup/mirror.js'
import { panel } from './web.js'
import { bot, validateMiniApp, type BotConfig } from './telegram.js'
import { serveBridge } from './telegram-bridge.js'
import { webMode, recordProof } from './access.js'
import { consumeTicket, ticket } from './tickets.js'
import { acquireWriter } from '../../packages/backup/lock.js'
import { routes } from './routes.js'
import Fastify, { type FastifyRequest, type FastifyInstance } from 'fastify'
import type { ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { protocol } from '../../packages/core/protocol.js'
import {
  deviceIdParams,
  loginRequest,
  projectRequest,
  webMiniAppRequest,
  webTicketRequest,
} from '../../packages/core/http.js'
import { connect, file, migrate, projects, validProject } from '../../packages/database/index.js'
import { claim, digest, issue, secret, verify } from './auth.js'
import { SyncError } from '../../packages/sync/protocol.js'

type Options = {
  home: string
  journal?: JournalMirror
  backupDirectory?: string
  telegram?: BotConfig
  telegramBridge?: string
  web?: boolean
  clock?: () => number
  tls?: { key: string; cert: string }
  consolidation?: { project: string; intervalMs?: number }
}
export function createServer(options: Options) {
  const unlock = acquireWriter(options.home)
  try {
    const app = build(options)
    app.addHook('onClose', async () => unlock())
    return app
  } catch (e) {
    unlock()
    throw e
  }
}
function build({
  home,
  journal,
  backupDirectory,
  web,
  telegram: botConfig,
  telegramBridge,
  clock = Date.now,
  tls,
  consolidation,
}: Options) {
  const telegram = botConfig && { ...botConfig }
  migrate(home)
  const { db, vectorVersion } = connect(file(home))
  if (!db.prepare('SELECT 1 FROM owner').get()) {
    db.close()
    throw new Error('Owner setup required')
  }
  let mode
  try {
    if (consolidation) {
      const { project, intervalMs } = consolidation
      if (!validProject.test(project) || !db.prepare('SELECT 1 FROM projects WHERE id=?').get(project))
        throw new RangeError('Choose an existing project for scheduled consolidation')
      if (
        intervalMs !== undefined &&
        (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647)
      )
        throw new RangeError('Invalid consolidation interval')
    }
    if (telegram && telegramBridge) throw new RangeError('Choose one Telegram transport')
    if (telegram && (!web || !tls)) throw new RangeError('Telegram requires HTTPS and web')
    if (telegram && (!Number.isSafeInteger(telegram.owner) || telegram.owner < 1))
      throw new RangeError('A positive integer Telegram owner ID is required')
    mode = webMode(db, telegram)
  } catch (error) {
    db.close()
    throw error
  }
  const mirror = journal ? () => mirrorJournal(home, journal) : undefined
  try {
    if (backupDirectory !== undefined) {
      if (!journal || !backupDirectory)
        throw new RangeError('Online backups require a directory and deletion journal')
      backupDirectory = onlineDirectory(home, backupDirectory, journal)
    }
    mirror?.()
  } catch (error) {
    db.close()
    throw error
  }
  const app = Fastify({
    logger: false,
    bodyLimit: 1024 * 1024,
    requestTimeout: 30000,
    ...(tls
      ? {
          https: { key: readFileSync(tls.key), cert: readFileSync(tls.cert), minVersion: 'TLSv1.2' as const },
        }
      : {}),
  }) as FastifyInstance
  drainPreconnections(app)
  const paths = web ? panel(app) : new Set<string>()
  const browsers = new Map<string, { csrf: string; expires: number }>()
  let telegramBot: ReturnType<typeof bot> | Awaited<ReturnType<typeof serveBridge>> | undefined
  function sessionKey(req: FastifyRequest) {
    const cookie = req.headers.cookie?.split(/;\s*/).find((pair) => pair.startsWith('__Host-memrova='))
    return digest(cookie?.split('=')[1] ?? '')
  }
  const sessions = new Map<string, number>()
  const identities = new WeakMap<FastifyRequest, string>()
  const streams = new Map<ServerResponse, string>()
  let minute = -1,
    total = 0,
    busy = false
  const attempts = new Map<string, number>()
  function limit(ip: string) {
    const current = Math.floor(clock() / 60000)
    if (current !== minute) {
      minute = current
      attempts.clear()
      total = 0
    }
    if (total >= 100 || (attempts.get(ip) ?? 0) >= 15) throw new SyncError(429, 'rate_limited')
    attempts.set(ip, (attempts.get(ip) ?? 0) + 1)
    total++
  }
  function owner(req: FastifyRequest) {
    if (identities.get(req) !== 'owner') throw new SyncError(403, 'owner_required')
  }
  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    const status = error instanceof z.ZodError ? 400 : (error.statusCode ?? 500)
    const code =
      error instanceof SyncError
        ? error.code
        : status === 413
          ? 'too_large'
          : status < 500
            ? 'invalid_request'
            : 'server_error'
    if (status === 429) reply.header('retry-after', '60')
    reply
      .code(status)
      .send({ code, message: code, request_id: req.id, retryable: status === 429 || status >= 500 })
  })
  app.setNotFoundHandler(() => {
    throw new SyncError(404, 'unknown_route')
  })
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const route = req.routeOptions.url
    if (route === '/health' || (route && paths.has(route))) return
    if (req.headers['x-memrova-protocol'] !== protocol) throw new SyncError(409, 'unsupported_protocol')
    if (route === '/v1/web/mode') return
    if (route === '/v1/login' || route === '/v1/web/login' || route === '/v1/pairings/claim') {
      limit(req.ip)
      return
    }
    if (web && req.headers.cookie) {
      const key = sessionKey(req),
        browser = browsers.get(key)
      if (browser && browser.expires > clock() && req.headers['x-memrova-csrf'] === browser.csrf) {
        identities.set(req, 'owner')
        return
      }
    }
    const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1]
    if (!token) throw new SyncError(401, 'unauthorized')
    const key = digest(token)
    if ((sessions.get(key) ?? 0) > clock()) {
      identities.set(req, 'owner')
      return
    }
    const row = db
      .prepare('UPDATE devices SET last_seen=? WHERE digest=? AND revoked_at IS NULL RETURNING id')
      .get(new Date(clock()).toISOString(), key)
    if (!row) throw new SyncError(401, 'unauthorized')
    identities.set(req, String(row.id))
  })
  app.addHook('preHandler', async (req) => {
    const id = identities.get(req)
    if (
      id &&
      id !== 'owner' &&
      !db.prepare('SELECT 1 FROM devices WHERE id=? AND revoked_at IS NULL').get(id)
    )
      throw new SyncError(401, 'unauthorized')
  })
  appearanceRoutes(app, db, owner)
  const requestBackup = backups(app, home, owner, backupDirectory, journal)
  const commands = routes(
    app,
    home,
    db,
    (req) => identities.get(req)!,
    owner,
    (stream) => {
      for (const res of streams.keys())
        if (!res.write('event: change\ndata: ' + JSON.stringify({ stream }) + '\n\n')) res.end()
    },
    limit,
    (id) => {
      for (const [response, device] of streams)
        if (id === device && !response.write('event: sync\ndata: {}\n\n')) response.end()
    },
    clock,
    mirror,
    consolidation,
  )
  app.get('/health', async () => ({ ok: true }))
  app.get('/v1/capabilities', async () => ({
    protocol,
    fts5: true,
    vectorVersion,
    features: ['pairing', 'revoke', 'sync', 'context', 'search', 'events', 'sync-requests'],
  }))
  async function authenticate(body: unknown) {
    const { password } = loginRequest.parse(body)
    if (busy) throw new SyncError(429, 'rate_limited')
    busy = true
    try {
      if (!(await verify(db, password))) throw new SyncError(401, 'unauthorized')
    } finally {
      busy = false
    }
  }
  if (web) {
    app.get('/v1/web/mode', async () => ({ mode }))
    app.post('/v1/web/login', async (req, reply) => {
      const input = webTicketRequest.safeParse(req.body)
      const mini = webMiniAppRequest.safeParse(req.body)
      if ((mode === 'mini' && !mini.success) || (mode === 'link' && !input.success))
        throw new SyncError(401, 'unauthorized')
      if (mini.success) {
        if (!telegram || !validateMiniApp(db, telegram, mini.data.initData, clock()))
          throw new SyncError(401, 'unauthorized')
        recordProof(db, telegram, 'mini', clock())
      } else if (input.success) {
        const source = consumeTicket(db, input.data.ticket, clock(), telegram)
        if (!source) throw new SyncError(401, 'unauthorized')
        if (source === 'bot' && telegram) recordProof(db, telegram, 'link', clock())
      } else await authenticate(req.body)
      for (const [key, s] of browsers) if (s.expires <= clock()) browsers.delete(key)
      browsers.delete(sessionKey(req))
      const value = secret(),
        csrf = secret()
      browsers.set(digest(value), { csrf, expires: clock() + 900000 })
      reply.header(
        'Set-Cookie',
        '__Host-memrova=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=900',
      )
      telegramBot?.notify?.('login')
      return { csrf }
    })
    app.post('/v1/web/login-link', async (req) => {
      owner(req)
      if (mode === 'mini') throw new SyncError(403, 'mini_only')
      limit(req.ip)
      await authenticate(req.body)
      return { ticket: ticket(db, clock()) }
    })
    app.post('/v1/web/logout', async (req, reply) => {
      owner(req)
      browsers.delete(sessionKey(req))
      reply.header('Set-Cookie', '__Host-memrova=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0')
      return { ok: true }
    })
  }
  app.post('/v1/login', async (req) => {
    if (mode !== 'password') throw new SyncError(401, 'unauthorized')
    await authenticate(req.body)
    for (const [key, expiry] of sessions) if (expiry <= clock()) sessions.delete(key)
    const token = secret()
    sessions.set(digest(token), clock() + 900000)
    telegramBot?.notify?.('login')
    return { token }
  })
  app.post('/v1/pairings', async (req) => {
    owner(req)
    return issue(db, clock())
  })
  app.post('/v1/pairings/claim', async (req) => {
    const grant = claim(db, req.body, clock())
    if (!grant) throw new SyncError(401, 'invalid_pairing')
    telegramBot?.notify?.('pairing')
    return grant
  })
  app.get('/v1/devices', async (req) => {
    owner(req)
    return db.prepare('SELECT id,name,version,last_seen,revoked_at FROM devices ORDER BY id').all()
  })
  app.post('/v1/devices/:id/revoke', async (req) => {
    owner(req)
    const { id } = deviceIdParams.parse(req.params)
    const row = db
      .prepare(
        'UPDATE devices SET digest=NULL,revoked_at=coalesce(revoked_at,?) WHERE id=? RETURNING id,revoked_at',
      )
      .get(new Date(clock()).toISOString(), id)
    if (!row) throw new SyncError(404, 'unknown_device')
    for (const [res, device] of streams) if (device === id) res.end()
    return row
  })
  app.get('/v1/projects', async () => projects(db))
  app.post('/v1/projects', async (req) => {
    owner(req)
    const { id } = projectRequest.parse(req.body)
    migrate(home, [id])
    return { id }
  })
  app.get('/v1/events', async (req, reply) => {
    const id = identities.get(req)!
    if (id === 'owner') throw new SyncError(403, 'device_required')
    reply.hijack()
    const res = reply.raw
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    res.write(': connected\n\n')
    streams.set(res, id)
    const timer = setInterval(() => {
      if (!res.write(': heartbeat\n\n')) res.end()
    }, 15000)
    res.on('close', () => {
      clearInterval(timer)
      streams.delete(res)
    })
  })
  if (telegramBridge) {
    app.addHook('onReady', async () => {
      try {
        telegramBot = await serveBridge(telegramBridge, home, db, requestBackup, commands.telegram)
      } catch {
        console.error('Telegram bridge unavailable. Check the private runtime directory.')
      }
    })
    app.addHook('preClose', async () => {
      await telegramBot?.stop()
    })
  } else if (telegram) {
    app.addHook('onListen', async () => {
      telegramBot = bot(db, { ...telegram, mode }, fetch, requestBackup, commands.telegram, home)
    })
    app.addHook('onClose', async () => telegramBot?.stop())
  }
  app.addHook('preClose', async () => {
    for (const res of streams.keys()) res.end()
  })
  app.addHook('onClose', async () => {
    db.close()
  })
  return app
}
export async function start(options: Options, host = '127.0.0.1', port = 3917) {
  if (!options.tls && !['127.0.0.1', '::1'].includes(host))
    throw new RangeError('TLS required outside loopback')
  const app = createServer(options)
  try {
    return { app, url: await app.listen({ host, port }) }
  } catch (e) {
    await app.close()
    throw e
  }
}
