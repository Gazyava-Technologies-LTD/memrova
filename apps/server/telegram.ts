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
export function replyTo(
  db: DatabaseSync,
  config: BotConfig,
  input: unknown,
  now: number,
  backup?: () => string,
  sync?: (request: boolean) => string,
) {
  const parsed = update.safeParse(input)
  if (!parsed.success) return
  const { message: m } = parsed.data
  if (m.chat.id !== config.owner || m.from.id !== config.owner || Math.abs(m.date * 1000 - now) > 60000)
    return
  switch (m.text) {
    case '/login':
      if (config.mode === 'mini') return 'Open the Memrova Mini App.'
      return config.url + '/#login=' + ticket(db, now, config)
    case '/mini':
      return config.mode === 'link' ? 'Use /login for a sign-in link.' : 'Open the Memrova Mini App.'
    case '/sync':
    case '/sync_status':
      return sync?.(m.text === '/sync') ?? 'Sync unavailable. Check the server.'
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
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined,
    offset = 0
  async function post(method: string, body: unknown) {
    const response = await send('https://api.telegram.org/bot' + config.token + '/' + method, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    })
    if (!response.ok) throw Error()
    return z.object({ ok: z.literal(true), result: z.unknown() }).parse(await response.json()).result
  }
  function sendMessage(text: string, miniApp = false) {
    return post('sendMessage', {
      chat_id: config.owner,
      text,
      link_preview_options: { is_disabled: true },
      ...(miniApp
        ? { reply_markup: { inline_keyboard: [[{ text: 'Memrova', web_app: { url: config.url } }]] } }
        : {}),
    })
  }
  const alerts = config.notifications === true ? securityNotifications(sendMessage) : undefined
  const stopHealth = alerts && home ? monitorTelegramHealth(home, db, alerts.observe) : undefined
  async function poll() {
    let wait = 500
    try {
      const updates = z
        .array(z.object({ update_id: z.int() }).loose())
        .parse(await post('getUpdates', { offset, timeout: 20, allowed_updates: ['message'] }))
      for (const entry of updates) {
        if (controller.signal.aborted) return
        offset = entry.update_id + 1
        const text = replyTo(db, config, entry, Date.now(), backup, sync)
        if (text) await sendMessage(text, text === 'Open the Memrova Mini App.')
      }
    } catch {
      wait = 30000
    }
    if (!controller.signal.aborted) timer = setTimeout(poll, wait)
  }
  void poll()
  return {
    notify: alerts?.notify,
    stop() {
      stopHealth?.()
      alerts?.stop()
      controller.abort()
      clearTimeout(timer)
    },
  }
}
