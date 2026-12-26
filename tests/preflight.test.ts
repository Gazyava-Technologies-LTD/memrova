import { it, expect } from 'vitest'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preflight } from '../apps/server/preflight.js'

it('probes bootstrap requirements without changing owner data or opening public HTTP', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-preflight-'))
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error()
    await expect(preflight(home, '0.0.0.0', addr.port, false)).rejects.toThrow('TLS')
    await expect(preflight(home, '127.0.0.1', addr.port, false)).rejects.toThrow('unavailable')
    server.close()
    await once(server, 'close')
    expect(await preflight(home, '127.0.0.1', addr.port, false)).toMatchObject({ snapshot: true, fts5: true })
    expect(readdirSync(home)).toEqual([])
  } finally {
    if (server.listening) server.close()
    rmSync(home, { recursive: true, force: true })
  }
})
