import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { connect, file, validProject } from '../database/index.js'

// Compare only shared state. Cursor keys, access grants, cached transcripts,
// pending commands and server-only receipts never appear in the report.
const projections = {
  revisions:
    'SELECT entity_id,revision,kind,payload,author,created_at,parent_rev,base_rev,server_seq,conflict_id,resolved_id FROM sync_revisions WHERE stream=? ORDER BY server_seq',
  heads: 'SELECT entity_id,revision,conflicted FROM sync_heads WHERE stream=? ORDER BY entity_id',
  sources: 'SELECT source_id,entity_id FROM sync_sources WHERE stream=? ORDER BY source_id,entity_id',
  conflicts:
    'SELECT conflict_id,entity_id,current_rev,variant_rev,resolved_rev FROM sync_conflicts WHERE stream=? ORDER BY conflict_id',
  deletions: 'SELECT entity_id,server_seq,deleted_at FROM sync_tombstones WHERE stream=? ORDER BY entity_id',
} as const

export function syncReport(home: string, project: string, side: 'device' | 'server') {
  if (!validProject.test(project)) throw new RangeError('Provide a project ID')
  const stream = 'project:' + project
  const path = side === 'server' ? file(home, project) : join(home, 'cache.db')
  const { db } = connect(path, false, true)
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    const table = side === 'server' ? 'sync_streams' : 'sync_cursors'
    const cursor = db.prepare('SELECT epoch FROM ' + table + ' WHERE stream=?').get(stream)
    if (!cursor) throw new RangeError('The selected project has no synchronization boundary yet')
    const hash = createHash('sha256')
    const format = 'memrova-sync-report-v1'
    const append = (value: unknown) => hash.update(JSON.stringify(value)).update('\n')
    append([format, stream, cursor.epoch])
    const counts: Record<string, number> = {}
    let unresolved = 0
    // Iterate in stable key order, without accumulating the archive in memory.
    for (const [name, sql] of Object.entries(projections)) {
      append(name)
      let count = 0
      for (const row of db.prepare(sql).iterate(stream)) {
        append(Object.values(row))
        if (name === 'conflicts' && row.resolved_rev === null) unresolved++
        count++
      }
      counts[name] = count
    }
    const queue =
      side === 'device'
        ? db
            .prepare(
              "SELECT count(*) FILTER (WHERE state='pending') AS pending, count(*) FILTER (WHERE state='rejected') AS rejected FROM outbox WHERE stream=?",
            )
            .get(stream)
        : null
    return { side, state: { format, sha256: hash.digest('hex'), counts, unresolved }, queue }
  } finally {
    db.close()
  }
}
