import { constants } from 'node:fs'
import { lstat, open, rename, unlink } from 'node:fs/promises'
import type { BigIntStats, Stats } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { storageHistoryDays, type StorageHistoryPoint } from '../../packages/core/http.js'

const dayMs = 86_400_000
const limit = 4096
const inFlightLimit = 16
const seriesSchema = z.strictObject({
  version: z.literal(1),
  database: z.string().regex(/^\d+:\d+:-?\d+$/),
  samples: z
    .array(z.strictObject({ day: z.int().nonnegative(), bytes: z.int().nonnegative() }))
    .max(storageHistoryDays),
})
type Series = z.infer<typeof seriesSchema>
type History = StorageHistoryPoint[] | null
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const fileIdentity = (info: BigIntStats) => [info.dev, info.ino, info.birthtimeNs].join(':')

function privateFile(info: Stats) {
  return (
    info.isFile() &&
    info.nlink === 1 &&
    info.size <= limit &&
    (!process.getuid || (info.uid === process.getuid() && (info.mode & 0o077) === 0))
  )
}

// Undefined means the name is available. Null preserves a foreign, corrupt
// or unreadable entry while letting callers use the current measurement.
async function load(path: string): Promise<Series | null | undefined> {
  let descriptor
  try {
    if (!privateFile(await lstat(path))) return null
    descriptor = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (!privateFile(await descriptor.stat())) return null
    const data = Buffer.alloc(limit + 1)
    const { bytesRead } = await descriptor.read(data)
    if (bytesRead > limit) return null
    return seriesSchema.safeParse(JSON.parse(data.toString('utf8', 0, bytesRead))).data ?? null
  } catch (error) {
    return missing(error) ? undefined : null
  } finally {
    await descriptor?.close()
  }
}

async function save(path: string, value: Series) {
  // The server's existing writer lock and the per-connection queue serialize
  // writers. A fixed staging name bounds leftovers after an abrupt stop.
  const pending = path + '.pending'
  try {
    if (!privateFile(await lstat(pending))) return
    await unlink(pending)
  } catch (error) {
    if (!missing(error)) return
  }
  const descriptor = await open(pending, 'wx', 0o600)
  try {
    try {
      await descriptor.writeFile(JSON.stringify(value) + '\n')
      await descriptor.sync()
    } finally {
      await descriptor.close()
    }
    await rename(pending, path)
  } finally {
    await unlink(pending).catch(() => undefined)
  }
}

async function walSize(path: string): Promise<bigint> {
  try {
    const wal = await lstat(path + '-wal', { bigint: true })
    if (!wal.isFile()) throw new Error('Invalid WAL file')
    return wal.size
  } catch (error) {
    if (missing(error)) return 0n
    throw error
  }
}

async function databaseSize(path: string, database: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await lstat(path, { bigint: true })
    const wal = await walSize(path)
    const after = await lstat(path, { bigint: true })
    if (
      !before.isFile() ||
      !after.isFile() ||
      fileIdentity(before) !== database ||
      fileIdentity(after) !== database
    )
      return
    // A checkpoint can grow the main file and truncate the WAL at the same
    // time. Retry if the main length moved while we looked at the WAL.
    if (before.size === after.size) {
      const bytes = Number(before.size + wal)
      return Number.isSafeInteger(bytes) ? bytes : undefined
    }
  }
}

async function measure(path: string, today: number): Promise<History> {
  const main = await lstat(path, { bigint: true })
  if (!main.isFile()) return null
  const database = fileIdentity(main)
  const sidecar = path + '.storage-history.json'
  const previous = await load(sidecar)
  const start = today - storageHistoryDays + 1
  const samples = new Map<number, number>()
  if (previous?.database === database) {
    for (const { day, bytes } of previous.samples) if (day >= start && day <= today) samples.set(day, bytes)
  }
  if (!samples.has(today)) {
    try {
      const current = await databaseSize(path, database)
      if (current !== undefined) {
        samples.set(today, current)
        if (previous !== null)
          await save(sidecar, {
            version: 1,
            database,
            samples: [...samples].map(([day, bytes]) => ({ day, bytes })),
          })
      }
    } catch {
      // Storage telemetry never blocks a user operation.
    }
  }
  if (!samples.size) return null
  return Array.from({ length: storageHistoryDays }, (_, i) => {
    const day = start + i
    return { day: new Date(day * dayMs).toISOString().slice(0, 10), bytes: samples.get(day) ?? null }
  })
}

export function storageHistory() {
  const current = new WeakMap<DatabaseSync, { day: number; ready: Promise<History> }>()
  const pending = new Set<Promise<History>>()
  let closing = false
  return {
    observe(db: DatabaseSync, now: number): Promise<History> {
      const day = Math.floor(now / dayMs)
      const previous = current.get(db)
      if (previous?.day === day) return previous.ready
      // No filesystem access on request handling. Only the first use of a
      // connection on each UTC day submits work to the filesystem worker pool.
      if (
        closing ||
        pending.size >= inFlightLimit ||
        day < storageHistoryDays ||
        day > 2_932_896 ||
        !Number.isInteger(day)
      )
        return Promise.resolve(null)
      const path = db.location()
      if (!path) return Promise.resolve(null)
      const ready = Promise.resolve(previous?.ready)
        .then(() => measure(path, day))
        .catch(() => null)
      current.set(db, { day, ready })
      pending.add(ready)
      void ready.then(() => pending.delete(ready))
      return ready
    },
    async close() {
      closing = true
      await Promise.all(pending)
    },
  }
}
