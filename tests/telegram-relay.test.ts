import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'
import { relayConfig, readRelayFile, runRelay } from '../apps/server/telegram-relay.js'
import { bridgeRequest } from '../apps/server/telegram-bridge.js'

const token = '123:' + randomUUID()
const settings = `MEMROVA_TELEGRAM_BOT_TOKEN=${token}
MEMROVA_TELEGRAM_OWNER_ID=321
MEMROVA_TELEGRAM_NOTIFICATIONS=false
`

it('requires a single dedicated token and numeric user, rejects ambiguous values without echoing input', () => {
  expect(relayConfig('# Example\r\n' + settings)).toEqual({ token, owner: 321, notifications: false })
  expect(relayConfig(settings.replace('false', 'true')).notifications).toBe(true)
  for (const input of [
    settings.replace(token, ''),
    settings.replace('ID=321', 'ID='),
    settings.replace('ID=321', 'ID=0'),
    settings.replace('ID=321', 'ID=1e3'),
    settings.replace('ID=321', 'ID=9007199254740992'),
    settings.replace('false', 'yes'),
    settings + settings,
    settings + 'OTHER=value',
    settings.replace(token, token + '/getMe'),
    settings.replace(token, '$(id)'),
  ]) {
    expect(() => relayConfig(input)).toThrow(/^Invalid Telegram configuration/)
  }
})

it.skipIf(!process.getuid)('requires a private single-link regular file', () => {
  const home = mkdtempSync(join(tmpdir(), 'mrv-credentials-'))
  const path = join(home, 'telegram.env')
  try {
    writeFileSync(path, settings, { mode: 0o600 })
    expect(readRelayFile(path).owner).toBe(321)
    chmodSync(path, 0o644)
    expect(() => readRelayFile(path)).toThrow()
    // A group-readable file in a normal directory is not a systemd credential.
    chmodSync(path, 0o440)
    vi.stubEnv('CREDENTIALS_DIRECTORY', home)
    try {
      expect(() => readRelayFile(path)).toThrow(/Private Telegram file/)
    } finally {
      vi.unstubAllEnvs()
    }
    chmodSync(path, 0o400)
    expect(readRelayFile(path).notifications).toBe(false)
    symlinkSync(path, path + '.other')
    expect(() => readRelayFile(path + '.other')).toThrow()
    linkSync(path, path + '.copy')
    expect(() => readRelayFile(path)).toThrow()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it.skipIf(!process.getuid)(
  'runs the command relay over a restricted socket with no panel URL or login ticket',
  async () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'mrv-relay-'))
    const home = join(dir, 'server')
    const password = randomUUID()
    const config = relayConfig(settings)
    await setup(home, password)
    const { app } = await start({ home, telegramBridge: dir }, '127.0.0.1', 0)
    const now = Math.floor(Date.now() / 1000)
    const message = (text: string, id = 321, type = 'private', date = now) => ({
      message: { chat: { id, type }, from: { id }, date, text },
    })
    const updates = [
      message('/backup', 123),
      message('/status', 321, 'group'),
      message('/status', 321, 'private', now - 90),
      message('/status'),
      message('/devices'),
      message('/login'),
      message('/mini'),
      message('/search omitted-query-530831'),
      message('/sync_status'),
    ].map((item, update_id) => ({ ...item, update_id }))
    updates.splice(4, 0, updates[3])
    const sent: Array<{ chat_id: number; text: string }> = []
    const calls: string[] = []
    let release: () => void = () => {}
    const done = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
      expect(options?.redirect).toBe('error')
      const method = String(url).split('/').at(-1)!
      calls.push(method)
      if (method === 'getMe') return Response.json({ ok: true, result: { is_bot: true, id: 123 } })
      if (method === 'getWebhookInfo') return Response.json({ ok: true, result: { url: '' } })
      if (method === 'getUpdates') return Response.json({ ok: true, result: updates.splice(0) })
      if (method !== 'sendMessage') throw Error('Unexpected request')
      sent.push(JSON.parse(String(options?.body)))
      if (sent.length === 6) release()
      return Response.json({ ok: true, result: true })
    })
    let running: Awaited<ReturnType<typeof runRelay>> | undefined
    try {
      expect(statSync(join(dir, 'commands.sock')).mode & 0o777).toBe(0o660)
      expect(await bridgeRequest(dir, '/projects')).toBe('Projects: 0')
      expect(await bridgeRequest(dir, '/backup')).toContain('unavailable')
      for (const path of ['/login', '/mini', '/search', '/v1/projects', '/status?x=1'])
        await expect(bridgeRequest(dir, path)).rejects.toThrow()
      const before = await bridgeRequest(dir, '/alerts')
      expect(JSON.parse(before).login).toBe(0)
      const result = await app.inject({
        method: 'POST',
        url: '/v1/login',
        headers: { 'x-memrova-protocol': '1' },
        payload: { password },
      })
      expect(result.statusCode).toBe(200)
      expect(JSON.parse(await bridgeRequest(dir, '/alerts')).login).toBe(1)
      running = await runRelay(config, dir, send)
      await done
      expect(calls.slice(0, 3)).toEqual(['getMe', 'getWebhookInfo', 'getUpdates'])
      expect(sent.every((m) => m.chat_id === 321)).toBe(true)
      expect(sent.map((m) => m.text)).toEqual([
        'Memrova online',
        'Active devices: 0',
        expect.stringContaining('HTTPS'),
        expect.stringContaining('HTTPS'),
        expect.stringContaining('unavailable'),
        'No authorized devices.',
      ])
      for (const text of [token, password, '#login=', 'omitted-query-530831', 'web_app', '127.0.0.1'])
        expect(JSON.stringify(sent)).not.toContain(text)
    } finally {
      running?.stop()
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

it.skipIf(!process.getuid)('will not poll a bot with an existing webhook or an invalid token', async () => {
  for (const failure of ['webhook', 'token']) {
    const send = vi.fn(async (url: Request | URL | string) => {
      if (failure === 'token') throw Error(token)
      return Response.json({
        ok: true,
        result: String(url).endsWith('/getMe')
          ? { is_bot: true, id: 123 }
          : { url: 'https://synthetic.invalid' },
      })
    })
    await expect(runRelay(relayConfig(settings), '/unavailable', send)).rejects.toThrow(
      /^Telegram (API|webhook)/,
    )
    expect(send.mock.calls.length).toBe(failure === 'token' ? 1 : 2)
  }
})

it.skipIf(!process.getuid)(
  'keeps password access up when the bridge path is unsafe or already taken',
  async () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'mrv-unsafe-'))
    const home = join(dir, 'server')
    const path = join(dir, 'commands.sock')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await setup(home, randomUUID())
      writeFileSync(path, 'preserve')
      for (const mode of [0o777, 0o700]) {
        chmodSync(dir, mode)
        const { app } = await start({ home, telegramBridge: dir }, '127.0.0.1', 0)
        try {
          expect((await app.inject('/health')).statusCode).toBe(200)
          expect(statSync(path).size).toBe(8)
        } finally {
          await app.close()
        }
      }
      expect(error).toHaveBeenCalledTimes(2)
    } finally {
      error.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

it.skipIf(!process.getuid)(
  'only relays new sign-in totals after opt-in and stops with the relay',
  async () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'mrv-alerts-'))
    const home = join(dir, 'server')
    const password = randomUUID()
    await setup(home, password)
    const { app } = await start({ home, telegramBridge: dir }, '127.0.0.1', 0)
    const sent: string[] = []
    const send: typeof fetch = async (url, options) => {
      if (String(url).endsWith('/getMe'))
        return Response.json({ ok: true, result: { is_bot: true, id: 123 } })
      if (String(url).endsWith('/getWebhookInfo')) return Response.json({ ok: true, result: { url: '' } })
      if (String(url).endsWith('/sendMessage')) {
        sent.push(JSON.parse(String(options?.body)).text)
        return Response.json({ ok: true, result: true })
      }
      return new Promise((_, reject) =>
        options?.signal?.addEventListener('abort', () => reject(Error('stopped'))),
      )
    }
    const signIn = () =>
      app.inject({
        method: 'POST',
        url: '/v1/login',
        headers: { 'x-memrova-protocol': '1' },
        payload: { password },
      })
    let relay: Awaited<ReturnType<typeof runRelay>> | undefined
    try {
      await signIn()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      relay = await runRelay({ ...relayConfig(settings), notifications: true }, dir, send)
      await signIn()
      await vi.advanceTimersByTimeAsync(10000)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2), { interval: 1 })
      await vi.advanceTimersByTimeAsync(10000)
      expect(sent).toEqual(['Memrova security activity.\nSuccessful owner sign-ins: 1'])
      relay.stop()
      await signIn()
      await vi.advanceTimersByTimeAsync(60000)
      expect(sent).toHaveLength(1)
    } finally {
      relay?.stop()
      vi.useRealTimers()
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
