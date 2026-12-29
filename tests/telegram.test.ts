import { it, expect, vi } from 'vitest'
import { randomUUID, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate, file, connect } from '../packages/database/index.js'
import { replyTo, bot, telegramTransport, validateMiniApp } from '../apps/server/telegram.js'
import { redeem } from '../apps/server/tickets.js'

it('distinguishes poll and reply failures, reports recovery once and never exposes API inputs', async () => {
  const states: string[] = []
  const token = randomUUID()
  let polls = 0
  const send: typeof fetch = async (url) => {
    if (String(url).endsWith('/getUpdates')) {
      polls++
      if (polls < 3) throw Error(token)
      return Response.json({ ok: true, result: [{ update_id: polls }] })
    }
    if (polls === 3) throw Error(token)
    return Response.json({ ok: true, result: true })
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const transport = telegramTransport({ token, owner: 321 }, send, (state) => states.push(state))
  try {
    transport.start(() => 'synthetic message')
    await vi.advanceTimersByTimeAsync(90501)
    expect(polls).toBe(5)
    expect(states).toEqual(['poll_failed', 'poll_ok', 'reply_failed', 'reply_ok'])
  } finally {
    transport.stop()
    vi.useRealTimers()
  }
})

it('accepts fresh owner messages and Mini App data only once, without network access', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-bot-'))
  migrate(home)
  const { db } = connect(file(home))
  const config = { owner: 123, token: randomUUID(), url: 'https://synthetic.invalid' }
  const now = Date.now()
  const message = {
    date: Math.floor(now / 1000),
    from: { id: 123 },
    chat: { type: 'private', id: 123 },
    text: '/login',
  }
  const input = { update_id: 1, message }
  try {
    expect(replyTo(db, config, { ...input, message: { ...message, from: { id: 321 } } }, now)).toBeUndefined()
    expect(
      replyTo(db, config, { ...input, message: { ...message, chat: { type: 'group', id: 123 } } }, now),
    ).toBeUndefined()
    let requested = 0
    const backup = () => {
      requested++
      return 'Scheduled'
    }
    const job = { ...input, message: { ...message, text: '/backup' } }
    expect(replyTo(db, config, job, now + 61000, backup)).toBeUndefined()
    expect(
      replyTo(db, config, { ...job, message: { ...job.message, from: { id: 444 } } }, now, backup),
    ).toBeUndefined()
    expect(
      replyTo(
        db,
        config,
        { ...job, message: { ...job.message, chat: { type: 'group', id: 123 } } },
        now,
        backup,
      ),
    ).toBeUndefined()
    expect(requested).toBe(0)
    expect(replyTo(db, config, job, now, backup)).toBe('Scheduled')
    expect(requested).toBe(1)
    const issue = () => replyTo(db, config, input, now)!.split('#login=')[1]
    const ticket = issue()
    expect(redeem(db, ticket, now, { ...config, owner: 321 })).toBe(false)
    expect(redeem(db, ticket, now, config)).toBe(true)
    expect(redeem(db, ticket, now, config)).toBe(false)
    expect(redeem(db, issue(), now + 60000, config)).toBe(false)
    const user = JSON.stringify({ id: 123 })
    const key = createHmac('sha256', 'WebAppData').update(config.token).digest()
    const hash = createHmac('sha256', key)
      .update('auth_date=' + message.date + '\nuser=' + user)
      .digest('hex')
    const data = new URLSearchParams({ user, auth_date: String(message.date), hash }).toString()
    expect(validateMiniApp(db, { ...config, owner: 321 }, data, now)).toBe(false)
    expect(validateMiniApp(db, config, data, now + 60000)).toBe(false)
    expect(validateMiniApp(db, config, data, now)).toBe(true)
    expect(validateMiniApp(db, config, data, now)).toBe(false)
    let called = 0
    const running = bot(db, config, async () => {
      called++
      throw Error()
    })
    await new Promise((resolve) => setImmediate(resolve))
    running.stop()
    expect(called).toBe(1)
    expect(replyTo(db, config, { ...input, message: { ...message, text: '/status' } }, now)).toContain(
      'online',
    )
  } finally {
    db.close()
    rmSync(home, { recursive: true, force: true })
  }
})
