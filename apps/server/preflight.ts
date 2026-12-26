import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdtempSync, statfsSync, rmSync } from 'node:fs'
import { connect, directory } from '../../packages/database/index.js'

// Run before creating an owner. The probe database contains no account data.
export async function preflight(home: string, host: string, port: number, tls: boolean) {
  if (!tls && !['127.0.0.1', '::1'].includes(host)) throw new RangeError('Provide TLS for non-loopback hosts')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid port')
  const space = statfsSync(directory(home))
  const freeBytes = space.bavail * space.bsize
  if (freeBytes < 16 * 1024 * 1024) throw new RangeError('Not enough storage for the service reserve')
  const probe = createServer((socket) => socket.destroy())
  probe.listen({ host, port, exclusive: true })
  try {
    await once(probe, 'listening')
  } catch {
    throw new RangeError('Requested address or port unavailable')
  } finally {
    if (probe.listening) probe.close()
  }
  const tmp = mkdtempSync(join(home, '.probe-'))
  try {
    const { db, vectorVersion } = connect(join(tmp, 'test.db'))
    try {
      db.exec("CREATE VIRTUAL TABLE checks USING fts5(body); INSERT INTO checks VALUES('memrova')")
      db.prepare('VACUUM INTO ?').run(join(tmp, 'copy.db'))
    } finally {
      db.close()
    }
    const restored = connect(join(tmp, 'copy.db'), false, true).db
    try {
      if (!restored.prepare("SELECT 1 FROM checks WHERE checks MATCH 'memrova'").get()) throw Error()
    } finally {
      restored.close()
    }
    return {
      platform: process.platform,
      arch: process.arch,
      freeBytes,
      port,
      tls,
      fts5: true,
      vectorVersion,
      snapshot: true,
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
