import { strict as assert } from 'node:assert'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { Client } from '../dist/packages/sdk/index.js'

const home = mkdtempSync(join(tmpdir(), 'memrova-web-'))
const password = randomUUID()
await setup(home, password)
const { app, url } = await start({ home, web: true }, '127.0.0.1', 0)
try {
  const index = await fetch(url)
  assert.equal(index.status, 200)
  assert.match(await index.text(), /Memrova/)
  assert.equal(index.headers.get('referrer-policy'), 'no-referrer')
  const admin = await new Client(url).login(password)
  const { ticket } = await admin.request('/v1/web/login-link', { password })
  const headers = { 'x-memrova-protocol': '1', 'content-type': 'application/json' }
  const post = (route, body) => fetch(url + route, { method: 'POST', headers, body: JSON.stringify(body) })
  const [a, b] = await Promise.all([post('/v1/web/login', { ticket }), post('/v1/web/login', { ticket })])
  assert.deepEqual([a.status, b.status].sort(), [200, 401])
  const response = a.ok ? a : b
  const cookie = response.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/)
  headers.cookie = cookie.split(';')[0]
  const read = () => fetch(url + '/v1/devices', { headers })
  assert.equal((await read()).status, 401)
  headers['x-memrova-csrf'] = (await response.json()).csrf
  assert.deepEqual(await (await read()).json(), [])
  assert.equal((await post('/v1/web/logout', {})).status, 200)
  assert.equal((await read()).status, 401)
  console.log('Panel served. Single redemption, CSRF, secure cookies and logout confirmed.')
} finally {
  await app.close()
  rmSync(home, { recursive: true, force: true })
}
