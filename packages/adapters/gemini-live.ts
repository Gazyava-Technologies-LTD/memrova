import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { decoder, ExportInputError } from './export-input.js'
import { gemini } from './gemini.js'
import { geminiScope, geminiTimestamp, geminiVisibility, prepareGeminiVisibility } from './gemini-privacy.js'
import { allowed } from './privacy.js'
import type { ProfileReport } from './profile.js'
import { object } from './records.js'
import { atomic, hash, ingest, prepareCache, report, type Accept, type ImportOptions } from './shared.js'

const source = 'gemini-cli'
const maxSessionBytes = 64 * 1024 * 1024
const maxRegistryBytes = 1024 * 1024
const nativeSession = /^session-.+\.jsonl$/
const signature = (info: BigIntStats) => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
const registryRoot = (root: string) => (process.platform === 'win32' ? root.toLowerCase() : root)

function directory(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return false
  if (!info.isDirectory() || realpathSync(path) !== path) throw new Error('Invalid Gemini directory')
  return true
}

function snapshot(path: string, expected: BigIntStats, maxBytes: number) {
  if (!expected.isFile() || expected.nlink !== 1n || expected.size > maxBytes || realpathSync(path) !== path)
    throw new Error('Invalid Gemini file')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
  try {
    const before = signature(expected)
    if (signature(fstatSync(fd, { bigint: true })) !== before) throw new Error('Gemini file changed')
    const data = Buffer.alloc(Number(expected.size))
    for (let offset = 0; offset < data.length; ) {
      const count = readSync(fd, data, offset, data.length - offset, offset)
      if (!count) throw new Error('Gemini file changed')
      offset += count
    }
    if (realpathSync(path) !== path || signature(lstatSync(path, { bigint: true })) !== before)
      throw new Error('Gemini file changed')
    return data
  } finally {
    closeSync(fd)
  }
}

function projectChats(profile: string, root: string) {
  if (!directory(profile)) throw new Error('Missing Gemini runtime profile')
  const registry = join(profile, 'projects.json')
  const info = lstatSync(registry, { bigint: true, throwIfNoEntry: false })
  if (!info) return
  const data = snapshot(registry, info, maxRegistryBytes)
  const projects = object(object(JSON.parse(decoder.decode(data))).projects)
  const normalizedRoot = registryRoot(root)
  if (!Object.hasOwn(projects, normalizedRoot)) return
  const slug = projects[normalizedRoot]
  if (typeof slug !== 'string' || !/^[a-z0-9-]+$/.test(slug)) throw new Error('Invalid Gemini project')
  const tmp = join(profile, 'tmp')
  const project = join(tmp, slug)
  if (!directory(tmp) || !directory(project)) return
  const marker = join(project, '.project_root')
  const owner = decoder.decode(snapshot(marker, lstatSync(marker, { bigint: true }), 65536)).trim()
  if (owner !== normalizedRoot) throw new Error('Gemini project owner differs')
  const chats = join(project, 'chats')
  if (directory(chats)) return chats
}

function activation(db: DatabaseSync, scope: string, options: ImportOptions, path: string, held: boolean) {
  const key = hash(scope, options.project, path)
  const now = Date.now()
  let since = now
  atomic(db, () => {
    db.prepare('INSERT OR IGNORE INTO import_gemini_profiles VALUES (?, ?)').run(key, now)
    since = Number(db.prepare('SELECT since FROM import_gemini_profiles WHERE id=?').get(key)?.since)
    if (held)
      db.prepare(
        'INSERT INTO import_gemini_visibility VALUES (?, 1, NULL) ON CONFLICT(id) DO UPDATE SET held=1',
      ).run(scope)
    else
      db.prepare(
        'UPDATE import_gemini_visibility SET held=0, through=max(coalesce(through, ?), ?) WHERE id=? AND held=1',
      ).run(now, now, scope)
  })
  return since
}

function scan(
  db: DatabaseSync,
  options: ImportOptions,
  accept: Accept,
  prior = new Map<string, string>(),
): ProfileReport {
  if (!isAbsolute(options.root) || !isAbsolute(options.path)) throw new Error('Expected absolute local paths')
  const path = resolve(options.path)
  const held = !!(options.privateMode || options.paused)
  // Keep the daemon's canonical root across polls and holds, even if it goes offline.
  const root = resolve(options.root)
  prepareCache(db, options)
  prepareGeminiVisibility(db)
  const scope = geminiScope(options, root)
  const since = activation(db, scope, options, path, held)
  const totals = { ...report(), files: 0, failed: 0, partial: 0, blocked: 0 }
  if (held) return totals
  let chats: string | undefined
  let files: string[]
  try {
    if (!directory(root)) throw new Error('Missing Gemini project root')
    if (!allowed(options, root, '')) return totals
    chats = projectChats(path, root)
    if (!chats) return totals
    files = readdirSync(chats).filter((name) => nativeSession.test(name))
  } catch {
    totals.failed++
    return totals
  }

  const current = new Map<string, string>()
  for (const name of files) {
    const file = join(chats, name)
    totals.files++
    let data: Buffer
    let observed: string
    try {
      const info = lstatSync(file, { bigint: true })
      observed = signature(info)
      if (prior.get(file) === observed) {
        current.set(file, observed)
        continue
      }
      data = snapshot(file, info, maxSessionBytes)
    } catch {
      totals.failed++
      continue
    }
    let rows
    const part = report()
    try {
      rows = Array.from(gemini(data, { ...options, source, path: file }, part))
      if (rows.some((row) => !Number.isFinite(geminiTimestamp(row)))) throw new Error('Invalid Gemini time')
    } catch (error) {
      if (error instanceof ExportInputError) {
        if (error.reason === 'partial_line') totals.partial++
        else totals.blocked++
        if (!totals.stopped || totals.stopped === 'partial_line') totals.stopped = error.reason
      } else {
        totals.errors++
        totals.blocked++
        totals.stopped = 'unknown_format'
      }
      continue
    }
    try {
      atomic(db, () => {
        const visibility = geminiVisibility(db, scope)
        const now = Date.now()
        for (const row of rows) {
          const hidden = row.cwd ? visibility.hidden(row) : false
          const skip =
            row.skip ||
            hidden ||
            geminiTimestamp(row) <= since ||
            (row.cwd && visibility.future(row, now)) === true
          if (!hidden && !row.skip && row.cwd && allowed(options, row.cwd, row.conversation))
            visibility.remember(row)
          ingest(
            db,
            options,
            { ...row, cwd: row.cwd ?? '', skip, kind: 'text', origin: 'log', source },
            part,
            accept,
          )
        }
      })
    } catch {
      totals.failed++
      continue
    }
    current.set(file, observed)
    for (const counter of [
      'read',
      'added',
      'known',
      'updated',
      'errors',
      'excluded',
      'outsideProject',
      'attachmentsSkipped',
    ] as const)
      totals[counter] += part[counter]
    if (part.from && (!totals.from || totals.from > part.from)) totals.from = part.from
    if (part.to && (!totals.to || totals.to < part.to)) totals.to = part.to
    for (const [label, row] of Object.entries(part.bySourceRole)) {
      const previous = totals.bySourceRole[label]
      if (!previous) totals.bySourceRole[label] = row
      else for (const key of Object.keys(row) as Array<keyof typeof row>) previous[key] += row[key]
    }
  }
  prior.clear()
  for (const [file, observed] of current) prior.set(file, observed)
  return totals
}

export function scanGeminiProfile(db: DatabaseSync, options: ImportOptions, accept: Accept) {
  return scan(db, options, accept)
}

export function watchGeminiProfile(
  db: DatabaseSync,
  options: ImportOptions,
  accept: Accept,
  onReport: (result: ProfileReport | { unavailable: true }) => void,
  intervalMs = 1500,
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 100) throw new Error('Invalid poll interval')
  const prior = new Map<string, string>()
  onReport(scan(db, options, accept, prior))
  const timer = setInterval(() => {
    let result
    try {
      result = scan(db, options, accept, prior)
    } catch {
      onReport({ unavailable: true })
      return
    }
    onReport(result)
  }, intervalMs)
  return () => clearInterval(timer)
}
