import type { DatabaseSync } from 'node:sqlite'
import { realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { preparedSql } from '../database/statements.js'
import type { Policy } from './privacy.js'

export function openCodeScope(policy: Policy) {
  return createHash('sha256')
    .update(JSON.stringify([policy.project, policy.profile, realpathSync(policy.root)]))
    .digest('hex')
}

// Apply the same deny intervals when a later manual export supplies a message
// that the reader could not see during a private interval (including outages).
export function openCodePrivate(db: DatabaseSync, policy: Policy, time: string, completed?: number) {
  const sql = preparedSql(db)
  if (!sql.get`SELECT 1 FROM sqlite_schema WHERE name='import_oc_private'`) return false
  const created = Date.parse(time)
  return !!sql.get`SELECT 1 FROM import_oc_private WHERE scope=${openCodeScope(policy)}
    AND started<=${Math.max(created, completed ?? created)} AND (ended IS NULL OR ended>=${created})`
}
