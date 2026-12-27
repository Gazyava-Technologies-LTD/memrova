import { execFileSync } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { createServer } from '../apps/server/index.js'
import { replyTo, type BotConfig } from '../apps/server/telegram.js'
import { securityNotifications } from '../apps/server/telegram-notifications.js'
import { connect, file } from '../packages/database/index.js'

// Routes and access policy are real. Static frontend assets are not needed for this test.
vi.mock('../apps/server/web.js', () => ({ panel: () => new Set<string>() }))

type Server = ReturnType<typeof createServer>
const headers = { 'x-memrova-protocol': '1' }
const config = { owner: 321, token: '123:' + randomUUID(), url: 'https://panel.synthetic.invalid' }
const success = () => Response.json({ ok: true, result: { message_id: 1 } })
const delivered = (text: string) => ({
  chat_id: config.owner,
  text,
  link_preview_options: { is_disabled: true },
})

async function withBot(
  notifications: boolean | undefined,
  exercise: (fixture: {
    app: Server
    home: string
    password: string
    now: number
    attempted: unknown[]
  }) => Promise<void>,
  sendMessage = async () => success(),
  updates?: unknown[],
) {
  const home = mkdtempSync(join(tmpdir(), 'memrova-telegram-alerts-'))
  const password = randomUUID()
  const now = Date.now()
  const tls = { cert: join(home, 'cert.pem'), key: join(home, 'key.pem') }
  const attempted: unknown[] = []
  let app: Server | undefined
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
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      switch (input) {
        case 'https://api.telegram.org/bot' + config.token + '/getUpdates':
          if (updates) return Response.json({ ok: true, result: updates.splice(0) })
          return new Promise((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('synthetic polling cancelled')), {
              once: true,
            })
          })
        case 'https://api.telegram.org/bot' + config.token + '/sendMessage':
          attempted.push(JSON.parse(String(init.body)))
          return sendMessage()
        default:
          throw new Error('Unexpected synthetic fetch')
      }
    })
    app = createServer({ home, tls, web: true, clock: () => now, telegram: { ...config, notifications } })
    await app.listen({ host: '127.0.0.1', port: 0 })
    await exercise({ app, home, password, now, attempted })
  } finally {
    try {
      await app?.close()
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
      rmSync(home, { force: true, recursive: true })
    }
  }
}

function login(app: Server, payload: object, url = '/v1/login') {
  return app.inject({ method: 'POST', url, headers, payload })
}
function issuePairing(app: Server, token: string) {
  return app.inject({
    method: 'POST',
    url: '/v1/pairings',
    headers: { ...headers, authorization: 'Bearer ' + token },
  })
}
function claim(app: Server, code: string, name: string) {
  return app.inject({
    method: 'POST',
    url: '/v1/pairings/claim',
    headers,
    payload: { code, name, version: '0.1.0' },
  })
}

function signedMini(config: BotConfig, now: number) {
  const fields = {
    auth_date: String(Math.floor(now / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id: config.owner, first_name: 'Synthetic account name' }),
  }
  const data = Object.entries(fields)
    .map(([name, value]) => name + '=' + value)
    .join('\n')
  const key = createHmac('sha256', 'WebAppData').update(config.token).digest()
  const hash = createHmac('sha256', key).update(data).digest('hex')
  return { initData: new URLSearchParams({ ...fields, hash }).toString() }
}

it('groups successful logins and pairings without exporting credentials, names, or failed attempts', async () => {
  await withBot(true, async ({ app, home, password, now, attempted }) => {
    expect((await login(app, { password: 42 })).statusCode).toBe(400)
    expect((await login(app, { password: randomUUID() })).statusCode).toBe(401)
    const owner = await login(app, { password })
    expect(owner.statusCode).toBe(200)
    expect((await login(app, { password }, '/v1/web/login')).statusCode).toBe(200)
    const mini = signedMini(config, now)
    expect((await login(app, mini, '/v1/web/login')).statusCode).toBe(200)
    expect((await login(app, mini, '/v1/web/login')).statusCode).toBe(401)

    const db = connect(file(home), false).db
    let ticket: string
    try {
      const message = {
        text: '/login',
        date: Math.floor(now / 1000),
        from: { id: config.owner },
        chat: { id: config.owner, type: 'private' },
      }
      ticket = replyTo(db, config, { update_id: 1, message }, now)!.split('#login=')[1]
    } finally {
      db.close()
    }
    expect((await login(app, { ticket }, '/v1/web/login')).statusCode).toBe(200)
    expect((await login(app, { ticket }, '/v1/web/login')).statusCode).toBe(401)
    const token = owner.json().token
    for (const name of ['Synthetic personal laptop', 'Synthetic work desktop']) {
      const pairing = await issuePairing(app, token)
      expect(pairing.statusCode).toBe(200)
      expect((await claim(app, pairing.json().code, name)).statusCode).toBe(200)
      expect((await claim(app, pairing.json().code, name)).statusCode).toBe(401)
    }
    // Issuing a credential has no success event beyond the original login.
    expect((await issuePairing(app, token)).statusCode).toBe(200)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/web/login-link',
          headers: { ...headers, authorization: 'Bearer ' + token },
          payload: { password },
        })
      ).statusCode,
    ).toBe(200)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(attempted).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(attempted).toEqual([
      delivered('Memrova security activity.\nSuccessful owner sign-ins: 4\nNew device pairings: 2'),
    ])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(attempted).toHaveLength(1)
  })
}, 15_000)

it('paces repeated delivery failures and cancels pending recovery attempts on shutdown', async () => {
  vi.useFakeTimers()
  const send = vi.fn(async () => {
    throw new Error('continued synthetic outage')
  })
  const alerts = securityNotifications(send)
  try {
    alerts.notify('login')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(send).toHaveBeenNthCalledWith(1, 'Memrova security activity.\nSuccessful owner sign-ins: 1')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(send).toHaveBeenNthCalledWith(
      2,
      'Memrova security notifications resumed. Some earlier alerts may be missing.',
    )
    await vi.advanceTimersByTimeAsync(59_999)
    expect(send).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(3)
    alerts.stop()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(send).toHaveBeenCalledTimes(3)
  } finally {
    alerts.stop()
    vi.useRealTimers()
  }
})

it('keeps security alerts disabled by default and rejects group IDs for notifications', async () => {
  await withBot(undefined, async ({ app, home, password, attempted }) => {
    const owner = await login(app, { password })
    expect(owner.statusCode).toBe(200)
    const pairing = await issuePairing(app, owner.json().token)
    expect((await claim(app, pairing.json().code, 'No alert device')).statusCode).toBe(200)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempted).toEqual([])
    await app.close()
    let invalid: Server | undefined
    try {
      expect(() => {
        invalid = createServer({
          home,
          web: true,
          tls: { cert: join(home, 'cert.pem'), key: join(home, 'key.pem') },
          telegram: { ...config, owner: -100_000_000_001, notifications: true },
        })
      }).toThrow('positive integer Telegram owner ID')
    } finally {
      await invalid?.close()
    }
  })
}, 15_000)

it('keeps authentication and pairing available during an in-flight Bot API failure and reports recovery once', async () => {
  const first = Promise.withResolvers<Response>()
  let calls = 0
  const send = () => (++calls === 1 ? first.promise : Promise.resolve(success()))
  await withBot(
    true,
    async ({ app, password, attempted }) => {
      expect((await login(app, { password })).statusCode).toBe(200)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(attempted).toEqual([delivered('Memrova security activity.\nSuccessful owner sign-ins: 1')])
      const owner = await login(app, { password })
      expect(owner.statusCode).toBe(200)
      const pairing = await issuePairing(app, owner.json().token)
      expect((await claim(app, pairing.json().code, 'Outage device')).statusCode).toBe(200)
      first.reject(new Error('synthetic unreachable Bot API'))
      await vi.advanceTimersByTimeAsync(29_999)
      expect(attempted).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempted).toEqual([
        delivered('Memrova security activity.\nSuccessful owner sign-ins: 1'),
        delivered(
          'Memrova security notifications resumed. Some earlier alerts may be missing.\nSuccessful owner sign-ins: 1\nNew device pairings: 1',
        ),
      ])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(attempted).toHaveLength(2)
      expect((await login(app, { password })).statusCode).toBe(200)
      await app.close()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(attempted).toHaveLength(2)
    },
    send,
  )
}, 15_000)

it('only queues an owner private sync request and reports actual device counts without names', async () => {
  const updates: unknown[] = []
  await withBot(
    undefined,
    async ({ app, password, now, attempted }) => {
      const token = (await login(app, { password })).json().token
      const pairing = await issuePairing(app, token)
      const device = (await claim(app, pairing.json().code, 'Confidential workstation')).json()
      const path = '/v1/devices/' + device.id + '/sync'
      const status = async () =>
        (
          await app.inject({
            method: 'GET',
            url: path,
            headers: { ...headers, authorization: 'Bearer ' + token },
          })
        ).json()
      const m = {
        date: Math.floor(now / 1000),
        chat: { type: 'private', id: config.owner },
        from: { id: config.owner },
        text: '/sync',
      }
      updates.push(
        { update_id: 1, message: { ...m, from: { id: 123 } } },
        { update_id: 2, message: { ...m, chat: { ...m.chat, type: 'group' } } },
        { update_id: 3, message: { ...m, date: m.date - 120 } },
      )
      await vi.advanceTimersByTimeAsync(500)
      expect(await status()).toBe(null)
      expect(attempted).toEqual([])
      updates.push({ update_id: 4, message: m })
      await vi.advanceTimersByTimeAsync(500)
      const queued = await status()
      expect(queued.state).toBe('pending')
      const summary = delivered(
        [
          'Latest sync requests for authorized devices.',
          'Waiting: 1',
          'Acknowledged: 0',
          'With rejected operations or conflicts: 0',
          'Expired: 0',
          'Use /sync_status to check again.',
        ].join('\n'),
      )
      expect(attempted).toEqual([summary])
      updates.push({ update_id: 5, message: { ...m, text: '/sync_status' } })
      await vi.advanceTimersByTimeAsync(500)
      expect(attempted).toEqual([summary, summary])
      expect(await status()).toEqual(queued)
    },
    undefined,
    updates,
  )
}, 15000)
