import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { acquireWriter } from '../../packages/backup/lock.js'
import { connect, file, transaction } from '../../packages/database/index.js'
import { SyncError } from '../../packages/sync/protocol.js'
import { verify } from './auth.js'
import type { BotConfig } from './telegram.js'
import { ticket, botBinding } from './tickets.js'

const mode = z.enum(['password', 'link', 'mini'])
export type LoginMode = z.infer<typeof mode>
// These optional settings belong to the current owner. Restoring a backup
// removes that owner and cascades to both access and enrollment state.
function initialize(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS web_access (
    owner INTEGER PRIMARY KEY REFERENCES owner(id) ON DELETE CASCADE,
    mode TEXT NOT NULL, binding TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS web_proofs (
    owner INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
    method TEXT NOT NULL, binding TEXT NOT NULL, verified INTEGER NOT NULL,
    PRIMARY KEY(owner,method)
  ) STRICT`)
}

export function webMode(db: DatabaseSync, telegram?: BotConfig): LoginMode {
  initialize(db)
  const row = db.prepare('SELECT * FROM web_access WHERE owner=1').get()
  if (!row) return 'password'
  const value = mode.parse(row.mode)
  if (value !== 'password' && (!telegram || row.binding !== botBinding(telegram)))
    throw new RangeError(
      'Telegram binding mismatch. Stop the server and run memrova admin web mode password.',
    )
  return value
}
export function recordProof(db: DatabaseSync, config: BotConfig, method: 'link' | 'mini', now: number) {
  db.prepare('INSERT OR REPLACE INTO web_proofs VALUES(1,?,?,?)').run(method, botBinding(config), now)
}

export async function administerWeb(home: string, password: string, choice: string, now = Date.now()) {
  if (choice !== 'login-link' && !mode.safeParse(choice).success)
    throw new RangeError('Choose password, link or mini')
  if (!existsSync(file(home))) throw new RangeError('Set up the server owner first')
  const unlock = acquireWriter(home)
  try {
    using db = connect(file(home), false).db
    if (!(await verify(db, password))) throw new SyncError(401, 'unauthorized')
    return transaction(db, () => {
      initialize(db)
      if (choice === 'login-link') {
        if (db.prepare('SELECT mode FROM web_access WHERE owner=1').get()?.mode === 'mini')
          throw new RangeError('Mini App only. Run memrova admin web mode password first.')
        return { ticket: ticket(db, now), expires_seconds: 60 }
      }
      const proof = db
        .prepare('SELECT binding FROM web_proofs WHERE owner=1 AND method=? AND verified>? AND verified<=?')
        .get(choice, now - 600000, now)
      if (choice !== 'password' && !proof)
        throw new RangeError('First complete that Telegram sign-in in password mode within ten minutes.')
      db.prepare('INSERT OR REPLACE INTO web_access VALUES(1,?,?)').run(choice, proof?.binding ?? null)
      db.exec('DELETE FROM web_proofs')
      // Keep used Mini App signatures until expiry, including across mode changes.
      db.exec("DELETE FROM login_tickets WHERE digest NOT LIKE 'used-mini:%'")
      return { mode: choice, recovery: 'Stop the server and run memrova admin web mode password' }
    })
  } finally {
    unlock()
  }
}
