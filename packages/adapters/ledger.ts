import type { DatabaseSync, SQLTagStore } from 'node:sqlite'

// Reuse statement plans across messages and batches, never permission decisions
// or query results. A different cache connection gets its own prepared statements.
const plans = new WeakMap<DatabaseSync, SQLTagStore>()

export function ledgerSql(db: DatabaseSync) {
  let sql = plans.get(db)
  if (!sql) {
    sql = db.createTagStore(8)
    plans.set(db, sql)
  }
  return sql
}
