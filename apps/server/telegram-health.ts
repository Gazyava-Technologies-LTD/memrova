import { lstatSync, statfsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { file } from '../../packages/database/index.js'
import type { OperationalHealth } from './telegram-notifications.js'

const sampleMs = 60_000
const maxProjects = 16
const maxConflictRows = 1_000
const reserveBytes = 16n * 1024n * 1024n

function openConflicts(db: DatabaseSync, stream: string) {
  const row = db
    .prepare(
      `SELECT count(*) AS inspected,
    count(*) FILTER (WHERE resolved_rev IS NULL) AS unresolved FROM (
      SELECT resolved_rev FROM sync_conflicts WHERE stream=? LIMIT ?
    )`,
    )
    .get(stream, maxConflictRows + 1)!
  return Number(row.inspected) > maxConflictRows ? null : Number(row.unresolved)
}

function conflictCount(home: string, global: DatabaseSync) {
  const projects = global.prepare('SELECT id FROM projects ORDER BY id LIMIT ?').all(maxProjects + 1)
  if (projects.length > maxProjects) return null
  let total = openConflicts(global, 'global')
  if (total === null) return null
  for (const { id } of projects) {
    const path = file(home, String(id))
    if (!lstatSync(path).isFile()) return null
    // Sampling should not wait for a busy database or retain project handles.
    const db = new DatabaseSync(path, { readOnly: true, timeout: 0 })
    try {
      const count = openConflicts(db, 'project:' + id)
      if (count === null) return null
      total += count
    } finally {
      db.close()
    }
  }
  return total
}

export function sampleTelegramHealth(home: string, db: DatabaseSync): OperationalHealth {
  let conflicts: OperationalHealth['conflicts'] = null
  let storageLow: OperationalHealth['storageLow'] = null
  try {
    conflicts = conflictCount(home, db)
  } catch {
    // One missing workspace makes the catalogue-wide count unavailable.
  }
  try {
    const { bavail, bsize } = statfsSync(home, { bigint: true })
    storageLow = bavail * bsize < reserveBytes
  } catch {
    // Disk pressure can still be checked independently on the next sample.
  }
  return { conflicts, storageLow }
}

export function monitorTelegramHealth(
  home: string,
  db: DatabaseSync,
  observe: (health: OperationalHealth) => void,
) {
  function schedule(): NodeJS.Timeout {
    return setTimeout(() => {
      observe(sampleTelegramHealth(home, db))
      timer = schedule()
    }, sampleMs).unref()
  }
  let timer = schedule()
  return () => clearTimeout(timer)
}
