import type { DatabaseSync } from 'node:sqlite'
import { digest, secret } from './auth.js'
export function ticket(db: DatabaseSync, now: number) {
  const value = secret()
  db.prepare('DELETE FROM login_tickets WHERE expires<=?').run(now)
  db.prepare('INSERT INTO login_tickets VALUES(?,?)').run(digest(value), now + 60000)
  return value
}
export function redeem(db: DatabaseSync, value: string, now: number) {
  return (
    db.prepare('DELETE FROM login_tickets WHERE digest=? AND expires>?').run(digest(value), now).changes === 1
  )
}
