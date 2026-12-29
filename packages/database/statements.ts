import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'

// On Node 24.22.3 SQLTagStore can keep the WAL open after DatabaseSync.close().
// Statements created by prepare() are finalized on close. Reuse one per literal
// and connection, binding every interpolated value on every call.
function statements(db: DatabaseSync) {
  const plans = new WeakMap<TemplateStringsArray, StatementSync>()
  function plan(parts: TemplateStringsArray) {
    let statement = plans.get(parts)
    if (!statement) {
      statement = db.prepare(parts.join('?'))
      plans.set(parts, statement)
    }
    return statement
  }
  return {
    get: (parts: TemplateStringsArray, ...values: SQLInputValue[]) => plan(parts).get(...values),
    all: (parts: TemplateStringsArray, ...values: SQLInputValue[]) => plan(parts).all(...values),
    run: (parts: TemplateStringsArray, ...values: SQLInputValue[]) => plan(parts).run(...values),
  }
}

const connections = new WeakMap<DatabaseSync, ReturnType<typeof statements>>()

export function preparedSql(db: DatabaseSync) {
  let sql = connections.get(db)
  if (!sql) {
    sql = statements(db)
    connections.set(db, sql)
  }
  return sql
}
