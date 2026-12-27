import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { monitorTelegramHealth, sampleTelegramHealth } from '../apps/server/telegram-health.js'
import { connect, file, migrate } from '../packages/database/index.js'

const statfs = vi.hoisted(() => vi.fn())
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  statfsSync: statfs,
}))

beforeEach(() => {
  statfs.mockReset().mockReturnValue({ bavail: 4096n, bsize: 4096n })
})

it('tests the process-available storage reserve and treats disk and conflict failures independently', () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-telegram-health-'))
  try {
    migrate(home)
    using global = connect(file(home), false).db
    expect(sampleTelegramHealth(home, global)).toEqual({ conflicts: 0, storageLow: false })
    statfs.mockReturnValue({ bavail: 4095n, bsize: 4096n, bfree: 100_000n })
    expect(sampleTelegramHealth(home, global)).toEqual({ conflicts: 0, storageLow: true })
    global.prepare('INSERT INTO projects VALUES (?,?)').run('missing', new Date().toISOString())
    expect(sampleTelegramHealth(home, global)).toEqual({ conflicts: null, storageLow: true })
    global.exec('DELETE FROM projects')
    statfs.mockImplementation(() => {
      throw new Error('synthetic statfs failure')
    })
    expect(sampleTelegramHealth(home, global)).toEqual({ conflicts: 0, storageLow: null })
    expect(statfs).toHaveBeenCalledWith(home, { bigint: true })
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})

it('marks the complete conflict count unavailable when a sampling limit is exceeded', () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-telegram-health-limit-'))
  try {
    migrate(home, ['project'])
    using global = connect(file(home), false).db
    using project = connect(file(home, 'project'), false).db
    project.exec(`WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM seq WHERE id<1000)
      INSERT INTO sync_conflicts SELECT 'project:project', 'c'||id, 'm'||id, 1, 2, 3 FROM seq`)
    project.exec("UPDATE sync_conflicts SET resolved_rev=NULL WHERE conflict_id='c1000'")
    expect(sampleTelegramHealth(home, global)).toEqual({ conflicts: 1, storageLow: false })
    project.exec("INSERT INTO sync_conflicts VALUES('project:project','c1001','m1001',1,2,3)")
    expect(sampleTelegramHealth(home, global)).toEqual({ conflicts: null, storageLow: false })
    project.exec('DELETE FROM sync_conflicts')
    global.exec(`WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM seq WHERE id<16)
      INSERT INTO projects SELECT 'catalogue-'||id, '2026-01-01T00:00:00.000Z' FROM seq`)
    expect(sampleTelegramHealth(home, global)).toEqual({ conflicts: null, storageLow: false })
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})

it('waits a minute between samples and stops all health reads at shutdown', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-telegram-monitor-'))
  vi.useFakeTimers()
  try {
    migrate(home)
    using global = connect(file(home), false).db
    const observed = vi.fn()
    const stop = monitorTelegramHealth(home, global, observed)
    try {
      await vi.advanceTimersByTimeAsync(59_999)
      expect(statfs).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(observed).toHaveBeenCalledExactlyOnceWith({ conflicts: 0, storageLow: false })
      stop()
      await vi.advanceTimersByTimeAsync(300_000)
      expect(statfs).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  } finally {
    vi.useRealTimers()
    rmSync(home, { force: true, recursive: true })
  }
})
