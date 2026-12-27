import { randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { analytics } from '../apps/server/analytics.js'
import { storageHistory } from '../apps/server/storage-history.js'
import { createBackup, createDeletionJournal, restoreBackup, verifyBackup } from '../packages/backup/index.js'
import { analyticsResult } from '../packages/core/http.js'
import { connect, file, migrate } from '../packages/database/index.js'

const today = Date.parse('2026-03-02T00:00:00Z')
const dayMs = 86_400_000
const folders: string[] = []

function directory() {
  const root = mkdtempSync(join(tmpdir(), 'memrova-storage-history-'))
  folders.push(root)
  return root
}

function sqlite(path: string) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE fixture(data BLOB)')
  return db
}

afterEach(() => {
  for (const root of folders.splice(0)) rmSync(root, { force: true, recursive: true })
})

it('samples measured SQLite and WAL lengths once per UTC day and leaves missing days unknown', async () => {
  const path = join(directory(), 'test.db')
  using db = sqlite(path)
  const metric = storageHistory()
  db.exec('INSERT INTO fixture VALUES(zeroblob(32000))')
  const initial = metric.observe(db, today)
  expect(metric.observe(db, today + dayMs - 1)).toBe(initial)
  const initialBytes = lstatSync(path).size + lstatSync(path + '-wal').size
  expect(initialBytes).toBeGreaterThan(lstatSync(path).size)
  const first = await initial
  expect(first).toHaveLength(30)
  expect(first?.at(-1)).toEqual({ day: '2026-03-02', bytes: initialBytes })
  expect(first?.at(-2)).toEqual({ day: '2026-03-01', bytes: null })
  db.exec('INSERT INTO fixture VALUES(zeroblob(64000)); PRAGMA wal_checkpoint(TRUNCATE)')
  const nextBytes = lstatSync(path).size
  expect(await metric.observe(db, today + dayMs - 1)).toEqual(first)
  expect((await storageHistory().observe(db, today + dayMs - 1))?.at(-1)?.bytes).toBe(initialBytes)
  expect((await metric.observe(db, today + 2 * dayMs))?.slice(-3)).toEqual([
    { day: '2026-03-02', bytes: initialBytes },
    { day: '2026-03-03', bytes: null },
    { day: '2026-03-04', bytes: nextBytes },
  ])
  expect(nextBytes).toBeGreaterThan(initialBytes)
  await metric.close()
})

it('bounds retained rows, redacts the filesystem path, and starts fresh after replacement', async () => {
  const root = directory()
  const path = join(root, 'test.db')
  const sidecar = path + '.storage-history.json'
  const metric = storageHistory()
  {
    using db = sqlite(path)
    for (let i = 0; i < 35; i++) await metric.observe(db, today + i * dayMs)
    const raw = readFileSync(sidecar, 'utf8')
    expect(raw).not.toContain(root)
    expect(JSON.parse(raw).samples).toHaveLength(30)
    expect(
      (await metric.observe(db, today + 34 * dayMs))?.filter(({ bytes }) => bytes !== null),
    ).toHaveLength(30)
  }
  const replacement = join(root, 'replacement.db')
  sqlite(replacement).close()
  renameSync(replacement, path)
  using reopened = new DatabaseSync(path)
  const rebuilt = await metric.observe(reopened, today + 35 * dayMs)
  expect(rebuilt?.filter(({ bytes }) => bytes !== null)).toHaveLength(1)
  expect(JSON.parse(readFileSync(sidecar, 'utf8')).samples).toHaveLength(1)
  expect(existsSync(sidecar + '.pending')).toBe(false)
  await metric.close()
})

it('keeps damaged and foreign entries untouched while returning observable disk use', async () => {
  const root = directory()
  const corrupt = join(root, 'invalid.db')
  using first = sqlite(corrupt)
  const bogus = 'Drifted legacy text with no metric'
  writeFileSync(corrupt + '.storage-history.json', bogus, { mode: 0o600 })
  const metric = storageHistory()
  expect((await metric.observe(first, today))?.at(-1)?.bytes).toBeGreaterThan(0)
  expect(readFileSync(corrupt + '.storage-history.json', 'utf8')).toBe(bogus)
  const oversized = join(root, 'oversized.db')
  using second = sqlite(oversized)
  writeFileSync(oversized + '.storage-history.json', Buffer.alloc(4097), { mode: 0o600 })
  expect((await metric.observe(second, today))?.at(-1)?.bytes).toBeGreaterThan(0)
  expect(lstatSync(oversized + '.storage-history.json').size).toBe(4097)
  if (process.platform !== 'win32') {
    const linked = join(root, 'linked.db')
    const other = join(root, 'unknown-file')
    using third = sqlite(linked)
    writeFileSync(other, bogus, { mode: 0o600 })
    symlinkSync(other, linked + '.storage-history.json')
    expect((await metric.observe(third, today))?.at(-1)?.bytes).toBeGreaterThan(0)
    expect(lstatSync(linked + '.storage-history.json').isSymbolicLink()).toBe(true)
    expect(readFileSync(other, 'utf8')).toBe(bogus)
  }
  await metric.close()
})

it('bounds concurrent sampling and accepts another active stream after capacity returns', async () => {
  const root = directory()
  const metric = storageHistory()
  const dbs = Array.from({ length: 17 }, (_, index) => sqlite(join(root, index + '.db')))
  try {
    const active = dbs.slice(0, -1).map((db) => metric.observe(db, today))
    expect(await metric.observe(dbs[16], today)).toBeNull()
    await Promise.all(active)
    expect((await metric.observe(dbs[16], today))?.at(-1)?.bytes).toBeGreaterThan(0)
  } finally {
    await metric.close()
    for (const db of dbs) db.close()
  }
})

it('keeps measurements scoped and separate from authoritative backup and restore', async () => {
  const root = directory()
  const home = join(root, 'server')
  const target = join(root, 'restored')
  const snapshot = join(root, 'snapshot.mrv')
  const journal = join(root, 'journal.mrv')
  const key = randomBytes(32)
  const metric = storageHistory()
  migrate(home, ['project', 'other'])
  {
    using project = connect(file(home, 'project'), false).db
    const measured = await metric.observe(project, today)
    expect(
      analyticsResult.parse(analytics(project, 'project:project', measured)).usage.storage_history,
    ).toEqual(measured)
    expect(existsSync(file(home, 'other') + '.storage-history.json')).toBe(false)
    expect(existsSync(file(home) + '.storage-history.json')).toBe(false)
  }
  await metric.close()
  createBackup(home, snapshot, key)
  createDeletionJournal(home, journal, key)
  expect(verifyBackup(snapshot, key).databases).toHaveLength(3)
  {
    const freshMetrics = storageHistory()
    using project = connect(file(home, 'project'), false).db
    await freshMetrics.observe(project, today + dayMs)
    await freshMetrics.close()
  }
  restoreBackup(snapshot, target, key, journal)
  expect(existsSync(file(target, 'project') + '.storage-history.json')).toBe(false)
  using restored = connect(file(target, 'project'), false).db
  const firstAfterRestore = await storageHistory().observe(restored, today + dayMs)
  expect(firstAfterRestore?.at(-2)).toEqual({ day: '2026-03-02', bytes: null })
  expect(firstAfterRestore?.at(-1)?.bytes).toBeGreaterThan(0)
})
