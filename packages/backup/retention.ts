import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { openSealed, seal } from './crypto.js'
import { json, publish, separate, syncDirectory } from './files.js'
import { acquireWriter } from './lock.js'
import { createBackup, verifyBackup } from './server.js'
import { lineage, supportedStorage } from './storage.js'

const markerName = '.memrova-retention.mrv'
const marker = z.strictObject({
  format: z.literal('memrova-retention'),
  version: z.literal(1),
  id: z.uuid(),
  source: z.uuid(),
})
const dayPattern = /^\d{4}-\d{2}-\d{2}$/
const lockName = '.memrova-writer'

function managedDirectory(home: string, input: string) {
  const path = resolve(input)
  separate(home, path)
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    mkdirSync(path, { mode: 0o700 })
    syncDirectory(dirname(path))
  }
  const entry = lstatSync(path)
  if (!entry.isDirectory() || (process.getuid && (entry.uid !== process.getuid() || entry.mode & 0o077)))
    throw new Error('Retention requires a private directory owned by the operator')
  const directory = realpathSync(path)
  separate(home, directory)
  separate(directory, home)
  return directory
}

function storeId(directory: string, source: string, key: Uint8Array) {
  const path = join(directory, markerName)
  if (lstatSync(path, { throwIfNoEntry: false })) {
    const stored = marker.parse(JSON.parse(openSealed(path, key).toString('utf8')))
    if (stored.source !== source) throw new Error('Retention directory belongs to different storage')
    return stored.id
  }
  if (readdirSync(directory).some((entry) => entry !== lockName))
    throw new Error('An empty directory is required to initialize retention')
  const id = randomUUID()
  publish(path, seal(json({ format: 'memrova-retention', version: 1, id, source }), key))
  return id
}

function sourceId(home: string) {
  const release = acquireWriter(home)
  try {
    supportedStorage(home)
    return lineage(home)
  } finally {
    release()
  }
}

function identity(path: string) {
  const file = lstatSync(path, { bigint: true })
  if (!file.isFile()) throw new Error('Managed archive must be a regular file')
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':')
}

function verifyArchive(directory: string, name: string, day: string, source: string, key: Uint8Array) {
  const path = join(directory, name)
  const file = identity(path)
  const result = verifyBackup(path, key)
  if (result.source !== source || result.createdAt.slice(0, 10) !== day || identity(path) !== file)
    throw new Error('Managed archive identity changed or does not match retention storage')
  return { name, day, path, file }
}

type Archive = ReturnType<typeof verifyArchive>

function week(day: string) {
  const date = new Date(day)
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return date.toISOString().slice(0, 10)
}

function perPeriod(archives: Archive[], limit: number, period: (day: string) => string) {
  const buckets = new Set<string>()
  const names: string[] = []
  for (const { day, name } of archives) {
    const key = period(day)
    if (buckets.has(key)) continue
    buckets.add(key)
    names.push(name)
    if (names.length === limit) break
  }
  return names
}

export function rotateBackups(home: string, path: string, key: Uint8Array, clock = Date.now) {
  const capturedAt = new Date(clock())
  const today = capturedAt.toISOString().slice(0, 10)
  if (!dayPattern.test(today)) throw new Error('Unsupported retention date')
  const directory = managedDirectory(home, path)
  const release = acquireWriter(directory)
  try {
    const source = sourceId(home)
    const prefix = 'snapshot-' + storeId(directory, source, key) + '-'
    const archives = readdirSync(directory)
      .sort()
      .reverse()
      .flatMap((name) => {
        if (!name.startsWith(prefix) || !name.endsWith('.mrv')) return []
        const day = name.slice(prefix.length, -4)
        return dayPattern.test(day) ? [verifyArchive(directory, name, day, source, key)] : []
      })
    if (archives[0] && today < archives[0].day) throw new Error('Retention clock precedes the latest archive')
    const name = prefix + today + '.mrv'
    const archive = join(directory, name)
    const created = archives[0]?.day !== today
    if (created) {
      createBackup(home, archive, key, capturedAt)
      archives.unshift(verifyArchive(directory, name, today, source, key))
    }
    const kept = {
      daily: perPeriod(archives, 7, (day) => day),
      weekly: perPeriod(archives, 4, week),
      monthly: perPeriod(archives, 6, (day) => day.slice(0, 7)),
    }
    const retain = new Set([...kept.daily, ...kept.weekly, ...kept.monthly])
    for (const { path, file } of archives) {
      if (identity(path) !== file) throw new Error('Managed archives changed before retention pruning')
    }
    // The verified newest archive is durable before unlinking any expired file.
    syncDirectory(directory)
    const removed: string[] = []
    try {
      for (const archive of archives) {
        if (retain.has(archive.name)) continue
        if (identity(archive.path) !== archive.file) throw new Error('Managed archive changed before removal')
        unlinkSync(archive.path)
        removed.push(archive.name)
      }
    } finally {
      if (removed.length) syncDirectory(directory)
    }
    return { archive, created, kept, removed }
  } finally {
    release()
  }
}
