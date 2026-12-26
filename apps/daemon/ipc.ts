import { createServer, request } from 'node:http'
import { chmodSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import type { DatabaseSync } from 'node:sqlite'
import { directory } from '../../packages/database/index.js'
import { action, type LocalAction, type Workspace } from './actions.js'
import { markDelivery } from '../../packages/memory/index.js'

function socket(home: string) {
  if (!process.getuid) throw new RangeError('User-restricted IPC requires POSIX sockets on this build')
  const stat = lstatSync(directory(home))
  if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)
    throw new RangeError('Private home directory required (0700)')
  const path = join(realpathSync(home), 'agent.sock')
  if (Buffer.byteLength(path) > 100) throw new RangeError('Use a shorter home path')
  return path
}
export async function serve(home: string, db: DatabaseSync, ws: Workspace, onPending?: () => void) {
  const path = socket(home)
  const server = createServer({ requestTimeout: 5000 }, async (req, res) => {
    try {
      if (req.url !== '/tools' || req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
        throw Error()
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 512 * 1024) throw Error()
        chunks.push(chunk)
      }
      const { name, input, root } = JSON.parse(Buffer.concat(chunks).toString())
      if (realpathSync(root) !== ws.root) throw Error()
      const packet = action(db, ws, name, input)
      const result = packet.result
      if (result && typeof result === 'object' && 'outcome' in result && result.outcome === 'pending')
        onPending?.()
      if (
        (name === 'context_get' || name === 'context_hook') &&
        result &&
        typeof result === 'object' &&
        'context_id' in result &&
        (name !== 'context_hook' || ('text' in result && result.text))
      )
        res.once('finish', () => {
          if (db.isOpen) markDelivery(db, String(result.context_id), 'sent')
        })
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(packet))
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(path)
  await once(server, 'listening')
  chmodSync(path, 0o600)
  return server
}
export function invoke(
  home: string,
  root: string,
  name: LocalAction,
  input: unknown,
): Promise<ReturnType<typeof action>> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket(home),
        path: '/tools',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(5000),
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw Error()
            resolve(JSON.parse(Buffer.concat(chunks).toString()))
          } catch {
            reject(new Error('Local request rejected'))
          }
        })
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify({ root, name, input }))
  })
}
