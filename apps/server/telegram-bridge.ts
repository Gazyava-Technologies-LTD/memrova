import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, lstatSync, realpathSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { operation } from './telegram.js'
import { sampleTelegramHealth } from './telegram-health.js'
import type { SecurityEvent } from './telegram-notifications.js'

// Only these exact operations may cross the socket. Never forward a user-supplied path or body.
export const operations = new Set([
  '/status',
  '/projects',
  '/devices',
  '/stats',
  '/sync',
  '/sync_status',
  '/backup',
])
function socket(directory: string) {
  const path = resolve(directory)
  const info = lstatSync(path)
  if (!process.getuid || !info.isDirectory() || (info.mode & 0o027) !== 0 || realpathSync(path) !== path)
    throw Error('A private Telegram runtime directory is required')
  return join(path, 'commands.sock')
}

export async function serveBridge(
  directory: string,
  home: string,
  db: DatabaseSync,
  backup: () => string,
  sync: (request: boolean) => string,
) {
  const path = socket(directory)
  if (lstatSync(directory).uid !== process.getuid?.() || lstatSync(path, { throwIfNoEntry: false }))
    throw Error('Telegram runtime directory is occupied or not owned by the server')
  const counters = { instance: randomUUID(), login: 0, pairing: 0 }
  let observed = 0
  let health: ReturnType<typeof sampleTelegramHealth> | undefined
  const server = createServer(
    { requestTimeout: 3000, headersTimeout: 3000, maxHeaderSize: 1024 },
    (req, res) => {
      res.setHeader('connection', 'close')
      if (
        req.method !== 'POST' ||
        !req.url ||
        req.headers['transfer-encoding'] ||
        Number(req.headers['content-length'] ?? 0) !== 0
      ) {
        res.writeHead(400).end()
        return
      }
      try {
        if (req.url === '/alerts') {
          if (!health || Date.now() - observed >= 60000) {
            health = sampleTelegramHealth(home, db)
            observed = Date.now()
          }
          res.end(JSON.stringify({ ...counters, ...health }))
        } else if (operations.has(req.url)) {
          res.end(operation(db, req.url, backup, sync))
        } else res.writeHead(404).end()
      } catch {
        res.writeHead(503).end()
      }
    },
  )
  server.maxConnections = 8
  server.maxRequestsPerSocket = 1
  server.listen(path)
  await once(server, 'listening')
  try {
    chmodSync(path, 0o660)
  } catch (error) {
    server.close()
    throw error
  }
  return {
    notify(event: SecurityEvent) {
      counters[event]++
    },
    async stop() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export function bridgeRequest(directory: string, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket(directory),
        method: 'POST',
        path,
        agent: false,
        signal: AbortSignal.timeout(4000),
      },
      (res) => {
        let result = ''
        res.setEncoding('utf8')
        res.on('error', reject)
        res.on('data', (chunk: string) => {
          result += chunk
          if (result.length > 2048) res.destroy(Error('Unexpected Telegram response'))
        })
        res.on('end', () => {
          if (res.statusCode !== 200 || !result) reject(Error('Telegram operation unavailable'))
          else resolve(result)
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}
