import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'

it('drains an active request while closing unused speculative connections at shutdown', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-stop-'))
  await setup(home, randomUUID())
  const { app, url } = await start({ home }, '127.0.0.1', 0)
  const port = Number(new URL(url).port)
  const unused = connect(port, '127.0.0.1')
  const active = connect(port, '127.0.0.1')
  try {
    await Promise.all([once(unused, 'connect'), once(active, 'connect')])
    const started = once(app.server, 'request')
    const response = once(active, 'data')
    const body = '{"password":"synthetic"}'
    active.write(
      'POST /v1/login HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nx-memrova-protocol: 1\r\nContent-Type: application/json\r\nContent-Length: ' +
        body.length +
        '\r\n\r\n',
    )
    await started
    const shutdown = app.close()
    await new Promise((resolve) => setImmediate(resolve))
    active.write(body)
    expect(String((await response)[0])).toContain('401 Unauthorized')
    await Promise.race([
      shutdown,
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Shutdown waiting for unused socket')), 1500)
        timer.unref()
        void shutdown.finally(() => clearTimeout(timer))
      }),
    ])
  } finally {
    active.destroy()
    unused.destroy()
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})
