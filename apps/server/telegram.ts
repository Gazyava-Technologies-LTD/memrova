import { createHmac, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { digest } from './auth.js'
import type { LoginMode } from './access.js'
import { ticket } from './tickets.js'
import { projects } from '../../packages/database/index.js'
import { securityNotifications } from './telegram-notifications.js'
import { monitorTelegramHealth } from './telegram-health.js'

export interface BotConfig {
  token: string
  owner: number
  url: string
  mode?: LoginMode
  notifications?: boolean
}
const mac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export function validateMiniApp(db: DatabaseSync, config: BotConfig, data: string, now: number) {
  const fields = new URLSearchParams(data)
  if (new Set(fields.keys()).size !== fields.size) return false
  const hash = fields.get('hash')
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return false
  fields.delete('hash')
  const canonical = [...fields]
    .map(([key, value]) => key + '=' + value)
    .sort()
    .join('\n')
  const auth = Number(fields.get('auth_date')) * 1000
  if (!Number.isSafeInteger(auth) || auth > now || auth + 60000 <= now) return false
  if (!timingSafeEqual(mac(mac('WebAppData', config.token), canonical), Buffer.from(hash, 'hex')))
    return false
  try {
    if (JSON.parse(fields.get('user') ?? 'null').id !== config.owner) return false
  } catch {
    return false
  }
  db.prepare('DELETE FROM login_tickets WHERE expires<=?').run(now)
  return (
    db
      .prepare('INSERT OR IGNORE INTO login_tickets VALUES(?,?)')
      .run('used-mini:' + digest('mini:' + hash), auth + 60000).changes === 1
  )
}
const update = z.object({
  update_id: z.int(),
  message: z.object({
    from: z.object({ id: z.int() }),
    chat: z.object({ id: z.int(), type: z.literal('private') }),
    text: z.string().max(512),
    date: z.int(),
  }),
})
export function ownerCommand(owner: number, input: unknown, now: number) {
  const parsed = update.safeParse(input)
  if (!parsed.success) return
  const { message: m } = parsed.data
  if (m.chat.id !== owner || m.from.id !== owner || Math.abs(m.date * 1000 - now) > 60000) return
  return m.text
}
export function replyTo(
  db: DatabaseSync,
  config: BotConfig,
  input: unknown,
  now: number,
  backup?: () => string,
  sync?: (request: boolean) => string,
) {
  const command = ownerCommand(config.owner, input, now)
  if (!command) return
  switch (command) {
    case '/login':
      if (config.mode === 'mini') return 'Open the Memrova Mini App.'
      return config.url + '/#login=' + ticket(db, now, config)
    case '/mini':
      return config.mode === 'link' ? 'Use /login for a sign-in link.' : 'Open the Memrova Mini App.'
    default:
      return operation(db, command, backup, sync)
  }
}
export function operation(
  db: DatabaseSync,
  command: string,
  backup?: () => string,
  sync?: (request: boolean) => string,
) {
  switch (command) {
    case '/sync':
    case '/sync_status':
      return sync?.(command === '/sync') ?? 'Sync unavailable. Check the server.'
    case '/backup':
      return backup?.() ?? 'Backup unavailable. Check the server.'
    case '/settings':
      return 'Text sharing disabled. Manage settings on your server.'
    case '/status':
      return 'Memrova online'
    case '/projects':
      return 'Projects: ' + projects(db).length
    case '/devices':
      return (
        'Active devices: ' + db.prepare('SELECT count(*) n FROM devices WHERE revoked_at IS NULL').get()!.n
      )
    case '/stats':
      return 'Global archive messages: ' + db.prepare('SELECT count(*) n FROM messages').get()!.n
    case '/agents':
      return 'Live agent state unavailable'
    default:
      return 'Command unavailable. No conversation text is shared.'
  }
}
export function bot(
  db: DatabaseSync,
  config: BotConfig,
  send = fetch,
  backup?: () => string,
  sync?: (request: boolean) => string,
  home?: string,
) {
  const transport = telegramTransport(config, send)
  const alerts = config.notifications === true ? securityNotifications(transport.sendMessage) : undefined
  const stopHealth = alerts && home ? monitorTelegramHealth(home, db, alerts.observe) : undefined
  transport.start((entry) => replyTo(db, config, entry, Date.now(), backup, sync))
  return {
    notify: alerts?.notify,
    stop() {
      stopHealth?.()
      alerts?.stop()
      transport.stop()
    },
  }
}

type Channel = 'poll' | 'reply'
export function telegramTransport(
  config: { token: string; owner: number; url?: string },
  send = fetch,
  report?: (state: `${Channel}_${'ok' | 'failed'}`) => void,
) {
  const controller = new AbortController()
  const states: Partial<Record<Channel, boolean>> = {}
  function transition(channel: Channel, ok: boolean) {
    if (controller.signal.aborted || states[channel] === ok) return
    states[channel] = ok
    report?.(`${channel}_${ok ? 'ok' : 'failed'}`)
  }
  let timer: NodeJS.Timeout | undefined,
    offset = 0
  async function post(method: string, body: unknown) {
    try {
      const response = await send('https://api.telegram.org/bot' + config.token + '/' + method, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      })
      if (!response.ok) throw Error()
      return z.object({ ok: z.literal(true), result: z.unknown() }).parse(await response.json()).result
    } catch {
      // Fetch errors can include the bot URL. Never propagate the underlying error.
      throw new Error('Telegram API request failed')
    }
  }
  function sendMessage(text: string, miniApp = false) {
    return post('sendMessage', {
      chat_id: config.owner,
      text,
      link_preview_options: { is_disabled: true },
      ...(miniApp && config.url
        ? { reply_markup: { inline_keyboard: [[{ text: 'Memrova', web_app: { url: config.url } }]] } }
        : {}),
    })
  }
  type Reply = (entry: unknown) => string | undefined | Promise<string | undefined>
  async function poll(reply: Reply) {
    let wait = 500
    let channel: Channel = 'poll'
    try {
      const updates = z
        .array(z.object({ update_id: z.int() }).loose())
        .parse(await post('getUpdates', { offset, timeout: 20, allowed_updates: ['message'] }))
      transition('poll', true)
      channel = 'reply'
      for (const entry of updates) {
        if (controller.signal.aborted) return
        if (entry.update_id < offset) continue
        offset = entry.update_id + 1
        const text = await reply(entry)
        if (text && !controller.signal.aborted) {
          await sendMessage(text, text === 'Open the Memrova Mini App.')
          transition('reply', true)
        }
      }
    } catch {
      transition(channel, false)
      wait = 30000
    }
    if (!controller.signal.aborted) timer = setTimeout(() => void poll(reply), wait)
  }
  return {
    async check() {
      const me = z
        .object({ is_bot: z.literal(true), id: z.int().positive() })
        .safeParse(await post('getMe', {}))
      if (!me.success || String(me.data.id) !== config.token.split(':')[0])
        throw Error('Telegram API identity mismatch')
      const webhook = z.object({ url: z.literal('') }).safeParse(await post('getWebhookInfo', {}))
      if (!webhook.success) throw Error('Telegram webhook already configured or unavailable')
    },
    sendMessage,
    start(reply: Reply) {
      void poll(reply)
    },
    stop() {
      controller.abort()
      clearTimeout(timer)
    },
  }
}
