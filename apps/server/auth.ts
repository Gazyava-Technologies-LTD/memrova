import { acquireWriter } from '../../packages/backup/lock.js'
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { migrate, connect, file, transaction } from '../../packages/database/index.js'
import { claimSchema, passwordSchema } from '../../packages/core/protocol.js'
export const digest = (secret: string) => createHash('sha256').update(secret).digest('hex')
export const secret = () => randomBytes(32).toString('base64url')
function derive(password: string, salt: Uint8Array) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 64, { N: 1 << 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  )
}
export async function setup(home: string, password: string) {
  passwordSchema.parse(password)
  const unlock = acquireWriter(home)
  try {
    migrate(home)
    const { db } = connect(file(home))
    try {
      if (db.prepare('SELECT 1 FROM owner').get()) return { created: false }
      const salt = randomBytes(16)
      const verifier = await derive(password, salt)
      const result = db.prepare('INSERT OR IGNORE INTO owner VALUES(1,?,?)').run(salt, verifier)
      return { created: !!result.changes }
    } finally {
      db.close()
    }
  } finally {
    unlock()
  }
}
export async function verify(db: DatabaseSync, password: string) {
  const row = db.prepare('SELECT * FROM owner').get()
  return !!row && timingSafeEqual(row.verifier as Uint8Array, await derive(password, row.salt as Uint8Array))
}
export function issue(db: DatabaseSync, now: number) {
  const code = randomBytes(8).toString('hex') + '.' + randomBytes(24).toString('base64url')
  const expires = now + 300000
  db.prepare('DELETE FROM pairings WHERE expires<=? OR failures>=5').run(now)
  db.prepare('INSERT INTO pairings(id,digest,expires) VALUES(?,?,?)').run(
    code.split('.')[0],
    digest(code),
    expires,
  )
  return { code, expires_at: new Date(expires).toISOString() }
}
export function claim(db: DatabaseSync, input: unknown, now: number) {
  const { code, name, version } = claimSchema.parse(input)
  return transaction(db, () => {
    const key = code.split('.')[0]
    const row = db
      .prepare('SELECT digest FROM pairings WHERE id=? AND expires>? AND failures<5')
      .get(key, now)
    if (!row) return null
    if (!timingSafeEqual(Buffer.from(String(row.digest)), Buffer.from(digest(code)))) {
      db.prepare('UPDATE pairings SET failures=failures+1 WHERE id=?').run(key)
      return null
    }
    db.prepare('DELETE FROM pairings WHERE id=?').run(key)
    const id = randomUUID(),
      token = secret()
    db.prepare('INSERT INTO devices(id,name,digest,version,last_seen) VALUES(?,?,?,?,?)').run(
      id,
      name,
      digest(token),
      version,
      new Date(now).toISOString(),
    )
    return { id, token }
  })
}
