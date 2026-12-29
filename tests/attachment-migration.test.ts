import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { connect, enableAttachments, file, migrate, status, transaction } from '../packages/database/index.js'
import { createBackup, createDeletionJournal, restoreBackup, verifyBackup } from '../packages/backup/index.js'

it('upgrades a consenting project atomically, preserves other schemas and verifies a mixed snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'memrova-mixed-'))
  try {
    const home = join(root, 'server')
    const backup = join(root, 'snapshot')
    const target = join(root, 'restored')
    const journal = join(root, 'journal')
    const key = randomBytes(32)
    migrate(home, ['notes', 'other'])
    const { db: global } = connect(file(home))
    const { db } = connect(file(home, 'notes'))
    try {
      expect(() => transaction(global, () => enableAttachments(global))).toThrow()
      expect(() => enableAttachments(db)).toThrow()
      expect(() =>
        transaction(db, () => {
          enableAttachments(db)
          throw new Error('transaction interrupted')
        }),
      ).toThrow('transaction interrupted')
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(4)
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='attachments'").get()).toBeUndefined()
      transaction(db, () => enableAttachments(db))
      transaction(db, () => enableAttachments(db))
    } finally {
      db.close()
      global.close()
    }
    migrate(home)
    const versions = [4, 5, 4]
    const snapshot = createBackup(home, backup, key)
    expect(snapshot.databases.map((d) => d.schema)).toEqual(versions)
    expect(verifyBackup(backup, key)).toEqual(snapshot)
    createDeletionJournal(home, journal, key)
    restoreBackup(backup, target, key, journal)
    expect(status(target).databases?.map((d) => d.version)).toEqual(versions)
    const { db: broken } = connect(file(target, 'other'))
    try {
      broken.exec('PRAGMA user_version=5; CREATE TABLE attachments (id TEXT)')
    } finally {
      broken.close()
    }
    expect(() => migrate(target)).toThrow()
    expect(() => createBackup(target, join(root, 'broken'), key)).toThrow()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
