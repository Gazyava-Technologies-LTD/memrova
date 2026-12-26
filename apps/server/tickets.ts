import type { DatabaseSync } from 'node:sqlite'
import { digest, secret } from './auth.js'
import type { BotConfig } from './telegram.js'

export function botBinding(config: BotConfig) {
  return digest(JSON.stringify([config.owner, config.url, config.token.split(':')[0]]))
}
export function ticket(db: DatabaseSync, now: number, telegram?: BotConfig) {
  const value = secret()
  db.prepare('DELETE FROM login_tickets WHERE expires<=?').run(now)
  const key = telegram ? 'bot:' + botBinding(telegram) + ':' + digest(value) : digest(value)
  db.prepare('INSERT INTO login_tickets VALUES(?,?)').run(key, now + 60000)
  return value
}
export function consumeTicket(db: DatabaseSync, value: string, now: number, telegram?: BotConfig) {
  const key = digest(value)
  const fromBot = telegram ? 'bot:' + botBinding(telegram) + ':' + key : null
  const row = db
    .prepare('DELETE FROM login_tickets WHERE digest IN (?,?) AND expires>? RETURNING digest')
    .get(key, fromBot, now)
  return row ? (row.digest === key ? 'owner' : 'bot') : undefined
}
export function redeem(db: DatabaseSync, value: string, now: number, telegram?: BotConfig) {
  return !!consumeTicket(db, value, now, telegram)
}
