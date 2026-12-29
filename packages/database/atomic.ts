import type { DatabaseSync } from 'node:sqlite'

export function atomic<T>(db: DatabaseSync, run: () => T): T {
  // A collector can include enqueue() in its own checkpoint transaction.
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT sync_write' : 'BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec(nested ? 'RELEASE sync_write' : 'COMMIT')
    return result
  } catch (error) {
    // SQLITE_FULL can roll the transaction back itself.
    if (db.isTransaction) db.exec(nested ? 'ROLLBACK TO sync_write; RELEASE sync_write' : 'ROLLBACK')
    throw error
  }
}
