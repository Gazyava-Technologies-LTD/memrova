import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  type Stats,
} from 'node:fs'
import { z } from 'zod'
import { bridgeRequest, operations } from './telegram-bridge.js'
import { securityNotifications } from './telegram-notifications.js'
import { ownerCommand, telegramTransport } from './telegram.js'

const invalid = () =>
  new RangeError(
    'Invalid Telegram configuration. Check the dedicated token, numeric owner ID and notifications setting.',
  )
export function relayConfig(raw: string) {
  const values = new Map<string, string>()
  for (const entry of raw.split(/\r?\n/)) {
    const line = entry.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^MEMROVA_TELEGRAM_(BOT_TOKEN|OWNER_ID|NOTIFICATIONS)=([^\s]+)$/.exec(line)
    if (!match || values.has(match[1])) throw invalid()
    values.set(match[1], match[2])
  }
  const token = values.get('BOT_TOKEN') ?? ''
  const owner = values.get('OWNER_ID') ?? ''
  const alerts = values.get('NOTIFICATIONS') ?? 'false'
  if (
    !/^[1-9]\d{0,15}:[A-Za-z0-9_-]{20,128}$/.test(token) ||
    !(/^[1-9]\d*$/.test(owner) && Number.isSafeInteger(Number(owner))) ||
    !['true', 'false'].includes(alerts)
  )
    throw invalid()
  return { token, owner: Number(owner), notifications: alerts === 'true' }
}

// With DynamicUser, systemd can grant read access via an ACL on a root-owned credential.
// The group bits then reflect the ACL mask. Never extend this exception to a user-supplied directory.
function systemdCredential(path: string, stat: Stats) {
  const dir = process.env.CREDENTIALS_DIRECTORY
  if (
    process.platform !== 'linux' ||
    !dir ||
    !/^\/run\/credentials\/[\w.@-]+\.service$/.test(dir) ||
    path !== dir + '/telegram.env' ||
    stat.uid !== 0 ||
    stat.gid !== 0 ||
    (stat.mode & 0o7777) !== 0o440 ||
    realpathSync(path) !== path
  )
    return false
  const parent = lstatSync(dir)
  return parent.isDirectory() && parent.uid === 0 && parent.gid === 0 && (parent.mode & 0o7777) === 0o550
}

export function readRelayFile(path: string) {
  if (!process.getuid) throw new RangeError('Telegram relay credentials require POSIX permissions')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (
      !stat.isFile() ||
      stat.size > 4096 ||
      stat.nlink !== 1 ||
      ((stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) && !systemdCredential(path, stat))
    )
      throw new RangeError('Private Telegram file required (0600 or 0400)')
    return relayConfig(readFileSync(fd, 'utf8'))
  } finally {
    closeSync(fd)
  }
}

const summary = z.object({
  instance: z.uuid(),
  login: z.int().nonnegative(),
  pairing: z.int().nonnegative(),
  conflicts: z.int().nonnegative().nullable(),
  storageLow: z.boolean().nullable(),
})
const help =
  'Memrova commands: /status /devices /projects /stats /sync /sync_status /backup /settings. Conversation text is disabled.'

export async function runRelay(config: ReturnType<typeof relayConfig>, directory: string, send = fetch) {
  const transport = telegramTransport({ token: config.token, owner: config.owner }, send, (state) =>
    console.error('Memrova Telegram ' + state),
  )
  await transport.check()
  await bridgeRequest(directory, '/status')
  const alerts = config.notifications ? securityNotifications(transport.sendMessage) : undefined
  let last: z.infer<typeof summary> | undefined
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  async function checkAlerts() {
    if (!alerts || stopped) return
    try {
      const current = summary.parse(JSON.parse(await bridgeRequest(directory, '/alerts')))
      if (last?.instance === current.instance) {
        for (const key of ['login', 'pairing'] as const) {
          const count = current[key] - last[key]
          if (count > 0) alerts.notify(key, count)
        }
      }
      last = current
      alerts.observe(current)
    } catch {
      /* Keep serving Telegram while the local server restarts. */
    }
    if (!stopped) timer = setTimeout(checkAlerts, 10000).unref()
  }
  if (alerts) await checkAlerts()
  transport.start(async (entry) => {
    const text = ownerCommand(config.owner, entry, Date.now())
    if (!text) return
    if (text === '/start' || text === '/help') return help
    if (text === '/settings')
      return 'Notifications: ' + (alerts ? 'on' : 'off') + '. Conversation text is disabled.'
    if (text === '/login' || text === '/mini')
      return 'Telegram sign-in requires a separate HTTPS panel. Use your existing private connection.'
    if (!operations.has(text)) return 'Command unavailable. No conversation text is shared.'
    try {
      return await bridgeRequest(directory, text)
    } catch {
      return 'Memrova unavailable. Check the server before retrying.'
    }
  })
  return {
    stop() {
      stopped = true
      clearTimeout(timer)
      alerts?.stop()
      transport.stop()
    },
  }
}
