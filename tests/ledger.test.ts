import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { preparedSql } from '../packages/database/statements.js'

it('releases the WAL immediately on close even when the import ledger is still reachable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memrova-ledger-'))
  const file = join(dir, 'cache.db')
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER PRIMARY KEY)')
    const sql = preparedSql(db)
    for (const id of [1, 2]) sql.run`INSERT INTO items VALUES (${id})`
    expect(sql.all`SELECT id FROM items ORDER BY id`).toEqual([{ id: 1 }, { id: 2 }])
    db.close()
    expect(existsSync(file + '-wal')).toBe(false)
    expect(() => sql.get`SELECT id FROM items`).toThrow()
  } finally {
    if (db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
