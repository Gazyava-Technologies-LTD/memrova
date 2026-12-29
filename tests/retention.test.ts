import { randomBytes } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createBackup,
  createDeletionJournal,
  restoreBackup,
  rotateBackups,
  verifyBackup,
} from '../packages/backup/index.js'
import { acquireWriter } from '../packages/backup/lock.js'
import { connect, file, migrate } from '../packages/database/index.js'
import { searchMessages } from '../packages/database/messages.js'
import { applyOwner, deleteEntity } from '../packages/sync/index.js'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, linkSync: vi.fn(fs.linkSync), unlinkSync: vi.fn(fs.unlinkSync) }
})

const roots: string[] = []
const time = (day: string) => new Date(day + 'T12:00:00.000Z')
const dateOf = (name: string) => name.slice(-14, -4)

afterEach(() => {
  vi.mocked(linkSync).mockReset()
  vi.mocked(unlinkSync).mockReset()
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memrova-retention-'))
  roots.push(root)
  const home = join(root, 'server')
  migrate(home, ['project'])
  const managed = join(root, 'managed')
  const key = randomBytes(32)
  const rotate = (day: string) => rotateBackups(home, managed, key, () => time(day).valueOf())
  return { root, home, managed, key, rotate }
}

it('retains the newest verified archive in each occupied UTC bucket and restores through the deletion journal', () => {
  const { root, home, managed, key, rotate } = fixture()
  const stream = 'project:project'
  const db = connect(file(home, 'project'), false).db
  const first = '1'.repeat(64)
  const second = '2'.repeat(64)
  try {
    for (const [seq, id] of [first, second].entries()) {
      expect(
        applyOwner(db, stream, {
          type: 'message.put',
          op_id: 'capture-' + seq,
          entity_id: id,
          base_rev: null,
          payload: {
            id,
            conversation_id: 'a'.repeat(64),
            native_id: 'a'.repeat(64),
            native_key: id,
            origin_type: 'export',
            source: 'fixture',
            profile: 'demo',
            seq,
            role: 'user',
            kind: 'text',
            occurred_at: time('2026-01-01').toISOString(),
            redacted_text: seq === 0 ? 'removed orchid' : 'retained aspen',
          },
        }).outcome,
      ).toBe('applied')
    }
  } finally {
    db.close()
  }
  rotate('2026-01-01')
  const manual = join(managed, 'manual.mrv')
  createBackup(home, manual, key, time('2026-01-02'))
  const manualBytes = readFileSync(manual)
  for (const day of [
    '2026-02-01',
    '2026-03-01',
    '2026-04-01',
    '2026-05-01',
    '2026-06-01',
    '2026-07-01',
    '2026-07-05',
    '2026-07-12',
    '2026-07-19',
    '2026-07-20',
    '2026-07-21',
    '2026-07-22',
    '2026-07-23',
    '2026-07-24',
    '2026-07-25',
  ])
    rotate(day)
  const result = rotate('2026-07-26')
  expect(result.created).toBe(true)
  expect(result.kept.daily.map(dateOf)).toEqual([
    '2026-07-26',
    '2026-07-25',
    '2026-07-24',
    '2026-07-23',
    '2026-07-22',
    '2026-07-21',
    '2026-07-20',
  ])
  expect(result.kept.weekly.map(dateOf)).toEqual(['2026-07-26', '2026-07-19', '2026-07-12', '2026-07-05'])
  expect(result.kept.monthly.map(dateOf)).toEqual([
    '2026-07-26',
    '2026-06-01',
    '2026-05-01',
    '2026-04-01',
    '2026-03-01',
    '2026-02-01',
  ])
  const kept = [...new Set(Object.values(result.kept).flat())].sort()
  expect(readdirSync(managed).sort()).toEqual(['.memrova-retention.mrv', 'manual.mrv', ...kept])
  expect(readFileSync(manual)).toEqual(manualBytes)
  expect(readFileSync(result.archive).includes(Buffer.from('retained aspen'))).toBe(false)
  const bytes = readFileSync(result.archive)
  expect(rotate('2026-07-26')).toEqual({ ...result, created: false, removed: [] })
  expect(readFileSync(result.archive)).toEqual(bytes)

  const project = connect(file(home, 'project'), false).db
  try {
    expect(deleteEntity(project, stream, first).deleted).toBe(1)
  } finally {
    project.close()
  }
  const journal = join(root, 'deletions.mrv')
  const restored = join(root, 'restored')
  createDeletionJournal(home, journal, key)
  const oldest = join(managed, result.kept.monthly.at(-1)!)
  expect(restoreBackup(oldest, restored, key, journal).databases).toBe(2)
  const recovered = connect(file(restored, 'project'), false).db
  try {
    expect(searchMessages(recovered, 'orchid', 20, stream)).toEqual([])
    expect(searchMessages(recovered, 'aspen', 20, stream)).toMatchObject([{ id: second }])
  } finally {
    recovered.close()
  }
}, 15000)

it('leaves snapshots untouched on a corrupt archive, foreign source, busy writer or unsafe destination', () => {
  const { root, home, managed, key, rotate } = fixture()
  const first = rotate('2026-06-01')
  const second = rotate('2026-06-02')
  const files = readdirSync(managed).sort()
  const bytes = readFileSync(second.archive)
  const broken = Buffer.from(bytes)
  broken[broken.length - 1] ^= 1
  writeFileSync(second.archive, broken)
  expect(() => rotate('2026-06-03')).toThrow('authentication failed')
  expect(readdirSync(managed).sort()).toEqual(files)
  expect(verifyBackup(first.archive, key).createdAt).toBe(time('2026-06-01').toISOString())
  writeFileSync(second.archive, bytes)
  expect(() => rotateBackups(home, managed, randomBytes(32))).toThrow('authentication failed')
  expect(() => rotate('2026-05-31')).toThrow('clock precedes')
  const other = fixture()
  expect(() => rotateBackups(other.home, managed, key)).toThrow('different storage')
  const release = acquireWriter(home)
  try {
    expect(() => rotate('2026-06-03')).toThrow('Storage is in use')
  } finally {
    release()
  }
  const releaseStore = acquireWriter(managed)
  try {
    expect(() => rotate('2026-06-03')).toThrow('Storage is in use')
  } finally {
    releaseStore()
  }
  expect(() => rotateBackups(home, join(home, 'inside'), key)).toThrow('outside')
  const occupied = join(root, 'occupied')
  mkdirSync(occupied, { mode: 0o700 })
  const keep = join(occupied, 'leave-me')
  writeFileSync(keep, 'unrelated')
  expect(() => rotateBackups(home, occupied, key)).toThrow('empty directory')
  expect(readFileSync(keep, 'utf8')).toBe('unrelated')
  if (process.platform !== 'win32') {
    const link = join(root, 'link')
    symlinkSync(managed, link, 'dir')
    expect(() => rotateBackups(home, link, key)).toThrow('private directory')
    const name = basename(second.archive).replace('2026-06-02', '2026-05-31')
    symlinkSync(keep, join(managed, name), 'file')
    expect(() => rotate('2026-06-03')).toThrow('regular file')
    expect(readFileSync(keep, 'utf8')).toBe('unrelated')
    unlinkSync(join(managed, name))
  }
  expect(readdirSync(managed).sort()).toEqual(files)
  expect(rotate('2026-06-03').created).toBe(true)
})

it('never prunes after publication failure and safely retries a partial prune', async () => {
  const { home, key, managed, rotate } = fixture()
  const { linkSync: realLink, unlinkSync: realUnlink } =
    await vi.importActual<typeof import('node:fs')>('node:fs')
  const first = rotate('2026-01-01')
  const prefix = basename(first.archive).slice(0, -14)
  const archiveOf = (day: string) => join(managed, prefix + day + '.mrv')
  const today = '2026-09-01'
  const latest = archiveOf(today)
  // Recreate a set awaiting pruning after a prior process interruption.
  for (const day of [
    '2026-02-01',
    '2026-03-01',
    '2026-04-01',
    '2026-05-01',
    '2026-06-01',
    '2026-07-01',
    '2026-08-01',
  ]) {
    createBackup(home, archiveOf(day), key, time(day))
  }
  const original = readdirSync(managed).sort()
  vi.mocked(linkSync).mockImplementation((source, target) => {
    if (target === latest) throw new Error('injected publication failure')
    realLink(source, target)
  })
  expect(() => rotate(today)).toThrow('injected publication failure')
  expect(readdirSync(managed).sort()).toEqual(original)
  vi.mocked(linkSync).mockReset()
  vi.mocked(unlinkSync).mockImplementation((path) => {
    if (path === archiveOf('2026-01-01')) throw new Error('injected prune failure')
    realUnlink(path)
  })
  expect(() => rotate(today)).toThrow('injected prune failure')
  expect(readdirSync(managed)).not.toContain(basename(archiveOf('2026-02-01')))
  const bytes = readFileSync(latest)
  expect(verifyBackup(latest, key).createdAt).toBe(time(today).toISOString())
  vi.mocked(unlinkSync).mockReset()
  expect(rotate(today)).toMatchObject({ created: false, removed: [basename(first.archive)] })
  expect(rotate(today)).toMatchObject({ created: false, removed: [] })
  expect(readFileSync(latest)).toEqual(bytes)
}, 30_000)
