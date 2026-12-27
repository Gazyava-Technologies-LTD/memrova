import type { DatabaseSync } from 'node:sqlite'
import { realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { Policy } from './privacy.js'

export function openCodeScope(policy: Policy) {
  return createHash('sha256')
    .update(JSON.stringify([policy.project, policy.profile, realpathSync(policy.root)]))
    .digest('hex')
}

// Apply the same deny intervals when a later manual export supplies a message
// that the reader could not see during a private interval (including outages).
export function openCodePrivate(db: DatabaseSync, policy: Policy, time: string, completed?: number) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='import_oc_private'").get()) return false
  const created = Date.parse(time)
  return !!db
    .prepare('SELECT 1 FROM import_oc_private WHERE scope=? AND started<=? AND (ended IS NULL OR ended>=?)')
    .get(openCodeScope(policy), Math.max(created, completed ?? created), created)
}
