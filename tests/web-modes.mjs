// Fastify injection only. No listener and no Telegram transport.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { administerWeb } from '../dist/apps/server/access.js'
import { createServer } from '../dist/apps/server/index.js'
import { replyTo } from '../dist/apps/server/telegram.js'
import { connect, file } from '../dist/packages/database/index.js'

const home = mkdtempSync(join(tmpdir(), 'memrova-modes-'))
const tls = { cert: join(home, 'fixture.pem'), key: join(home, 'fixture.key') }
const password = randomUUID()
const telegram = { owner: 987, token: '123:' + randomUUID(), url: 'https://synthetic.invalid' }
let now = Date.now()
const clock = () => now
const headers = { 'x-memrova-protocol': '1' }
const options = { home, clock, telegram, tls, web: true }
let app
function link() {
  const db = connect(file(home), false).db
  try {
    const update = {
      update_id: 1,
      message: {
        text: '/login',
        date: Math.floor(now / 1000),
        from: { id: telegram.owner },
        chat: { id: telegram.owner, type: 'private' },
      },
    }
    return replyTo(db, telegram, update, now).split('#login=')[1]
  } finally {
    db.close()
  }
}
function mini(owner = telegram.owner) {
  const fields = {
    auth_date: String(Math.floor(now / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id: owner }),
  }
  const check = Object.entries(fields)
    .map(([k, v]) => k + '=' + v)
    .join('\n')
  const key = createHmac('sha256', 'WebAppData').update(telegram.token).digest()
  const hash = createHmac('sha256', key).update(check).digest('hex')
  return { initData: new URLSearchParams({ ...fields, hash }).toString() }
}
const login = async (payload, url = '/v1/web/login') =>
  (await app.inject({ method: 'POST', url, headers, payload })).statusCode
const set = (choice) => administerWeb(home, password, choice, now)
async function start(mode) {
  app = createServer(options)
  assert.deepEqual((await app.inject({ url: '/v1/web/mode', headers })).json(), { mode })
}
try {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-keyout',
      tls.key,
      '-out',
      tls.cert,
    ],
    { stdio: 'ignore' },
  )
  await setup(home, password)
  await assert.rejects(set('mini'), /First complete/)
  await start('password')
  assert.equal(await login({ password }), 200)
  const one = { ticket: link() }
  assert.equal(await login(one), 200)
  assert.equal(await login(one), 401)
  const expired = { ticket: link() }
  now += 60001
  assert.equal(await login(expired), 401)
  await app.close()
  await assert.rejects(administerWeb(home, password, 'link', now + 600000), /First complete/)
  await set('link')
  const recovery = await set('login-link')
  await start('link')
  assert.equal(await login({ password }), 401)
  assert.equal(await login({ password }, '/v1/login'), 401)
  assert.equal(await login(mini()), 401)
  assert.equal(await login({ ticket: recovery.ticket }), 200)
  assert.equal(await login({ ticket: link() }), 200)
  await app.close()
  await set('password')
  await start('password')
  const valid = mini()
  assert.equal(await login(mini(123)), 401)
  assert.equal(await login(valid), 200)
  await app.close()
  await set('mini')
  await assert.rejects(set('login-link'), /Mini App only/)
  assert.throws(() => createServer({ ...options, telegram: { ...telegram, owner: 999 } }), /binding mismatch/)
  await start('mini')
  assert.equal(await login(valid), 401)
  assert.equal(await login({ password }), 401)
  assert.equal(await login({ ticket: link() }), 401)
  assert.equal(await login({ password }, '/v1/login'), 401)
  const fresh = mini()
  assert.deepEqual((await Promise.all([login(fresh), login(fresh)])).sort(), [200, 401])
  await app.close()
  await assert.rejects(administerWeb(home, randomUUID(), 'password', now), { statusCode: 401 })
  await set('password')
  app = createServer({ ...options, telegram: undefined })
  assert.equal(await login({ password }), 200)
  console.log('Three login modes, exclusive access, replay denial, binding and offline recovery passed.')
} finally {
  await app?.close()
  rmSync(home, { force: true, recursive: true })
}
