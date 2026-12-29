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
import type { ExportRecord } from './exports.js'
import { fileStamp } from './file-stamp.js'
import { replayGemini } from './gemini.js'
import { geminiScope, geminiTimestamp, geminiVisibility, prepareGeminiVisibility } from './gemini-privacy.js'
import { allowed } from './privacy.js'
import type { ProfileReport, WatchReport } from './profile.js'
import { object } from './records.js'
import { atomic, hash, ingest, prepareCache, report, type Accept, type ImportOptions } from './shared.js'

const source = 'gemini-cli'
const maxSessionBytes = 64 * 1024 * 1024
const maxRegistryBytes = 1024 * 1024
const readChunk = 1024 * 1024
const writeBatch = 64
const nativeSession = /^session-.+\.jsonl$/
const registryRoot = (root: string) => (process.platform === 'win32' ? root.toLowerCase() : root)
type Discovery = {
  registry?: { stamp: string; slug?: string }
  marker?: { path: string; stamp: string }
}

function directory(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return false
  if (!info.isDirectory() || realpathSync(path) !== path) throw new Error('Invalid Gemini directory')
  return true
}

function* snapshot(path: string, expected: BigIntStats, maxBytes: number) {
  if (!expected.isFile() || expected.nlink !== 1n || expected.size > maxBytes || realpathSync(path) !== path)
    throw new Error('Invalid Gemini file')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
  try {
    const before = fileStamp(expected)
    if (fileStamp(fstatSync(fd, { bigint: true })) !== before) throw new Error('Gemini file changed')
    const data = Buffer.alloc(Number(expected.size))
    for (let offset = 0; offset < data.length; ) {
      const count = readSync(fd, data, offset, Math.min(readChunk, data.length - offset), offset)
      if (!count) throw new Error('Gemini file changed')
      offset += count
      if (offset < data.length) yield
    }
    if (realpathSync(path) !== path || fileStamp(lstatSync(path, { bigint: true })) !== before)
      throw new Error('Gemini file changed')
    return data
  } finally {
    closeSync(fd)
  }
}

function drain<T>(work: Generator<void, T>): T {
  let step = work.next()
  while (!step.done) step = work.next()
  return step.value
}

function projectChats(profile: string, root: string, discovery: Discovery) {
  if (!directory(profile)) throw new Error('Missing Gemini runtime profile')
  const registry = join(profile, 'projects.json')
  const info = lstatSync(registry, { bigint: true, throwIfNoEntry: false })
  if (!info) return
  const normalizedRoot = registryRoot(root)
  const registryStamp = fileStamp(info)
  if (discovery.registry?.stamp !== registryStamp) {
    const data = drain(snapshot(registry, info, maxRegistryBytes))
    const projects = object(object(JSON.parse(decoder.decode(data))).projects)
    let slug: string | undefined
    if (Object.hasOwn(projects, normalizedRoot)) {
      const value = projects[normalizedRoot]
      if (typeof value !== 'string' || !/^[a-z0-9-]+$/.test(value)) throw new Error('Invalid Gemini project')
      slug = value
    }
    discovery.registry = { stamp: registryStamp, slug }
  }
  const slug = discovery.registry.slug
  if (!slug) return
  const tmp = join(profile, 'tmp')
  const project = join(tmp, slug)
  if (!directory(tmp) || !directory(project)) return
  const marker = join(project, '.project_root')
  const markerInfo = lstatSync(marker, { bigint: true })
  const markerStamp = fileStamp(markerInfo)
  if (discovery.marker?.path !== marker || discovery.marker.stamp !== markerStamp) {
    const owner = decoder.decode(drain(snapshot(marker, markerInfo, 65536))).trim()
    if (owner !== normalizedRoot) throw new Error('Gemini project owner differs')
    discovery.marker = { path: marker, stamp: markerStamp }
  }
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

function selection(db: DatabaseSync, options: ImportOptions) {
  if (!isAbsolute(options.root) || !isAbsolute(options.path)) throw new Error('Expected absolute local paths')
  const path = resolve(options.path)
  const held = !!(options.privateMode || options.paused)
  // Keep the daemon's canonical root across polls and holds, even if it goes offline.
  const root = resolve(options.root)
  prepareCache(db, options)
  prepareGeminiVisibility(db)
  const scope = geminiScope(options, root)
  return { path, root, held, scope, since: activation(db, scope, options, path, held) }
}

function newReport(): ProfileReport {
  return { ...report(), files: 0, failed: 0, partial: 0, blocked: 0 }
}

function mergeReport(totals: ProfileReport, part: ReturnType<typeof report>) {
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

function* scan(
  db: DatabaseSync,
  options: ImportOptions,
  accept: Accept,
  prior: Map<string, string>,
  totals: ProfileReport,
  selected: ReturnType<typeof selection>,
  discovery: Discovery,
) {
  const { path, root, held, scope, since } = selected
  if (held) return
  let chats: string | undefined
  let files: string[]
  try {
    if (!directory(root)) throw new Error('Missing Gemini project root')
    if (!allowed(options, root, '')) return
    chats = projectChats(path, root, discovery)
    if (!chats) return
    files = readdirSync(chats).filter((name) => nativeSession.test(name))
  } catch {
    totals.failed++
    return
  }

  const current = new Map<string, string>()
  let written = 0
  let writtenBytes = 0
  for (const name of files) {
    const file = join(chats, name)
    totals.files++
    if (totals.files % writeBatch === 0) yield
    let data: Buffer
    let observed: string
    const now = Date.now()
    try {
      const info = lstatSync(file, { bigint: true })
      observed = fileStamp(info)
      if (prior.get(file) === observed) {
        current.set(file, observed)
        continue
      }
      data = yield* snapshot(file, info, maxSessionBytes)
    } catch {
      totals.failed++
      continue
    }
    const rows: ExportRecord[] = []
    const part = report()
    let workspace: { conversation: string; directories: ReadonlySet<string> }
    try {
      const replay = replayGemini(data, { ...options, source, path: file }, part)
      let step = replay.next()
      while (!step.done) {
        if (step.value) {
          if (!Number.isFinite(geminiTimestamp(step.value))) throw new Error('Invalid Gemini time')
          rows.push(step.value)
        } else yield
        step = replay.next()
      }
      workspace = step.value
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
    // Validate the entire replay first, then commit independent messages in
    // bounded transactions. Do not retain a transaction across event loop turns.
    mergeReport(totals, part)
    try {
      for (let offset = 0; offset < rows.length; ) {
        if (!directory(root) || !directory(chats) || !allowed(options, root, ''))
          throw new Error('Gemini project changed')
        // The live profile and the workspace rules can change between batches.
        if (
          rows[offset]?.cwd &&
          [...workspace.directories].some((dir) => !allowed(options, dir, workspace.conversation))
        )
          throw new Error('Gemini workspace changed')
        const batch = report()
        const end = Math.min(rows.length, offset + writeBatch - written)
        let attempted = 0
        let bytes = 0
        try {
          atomic(db, () => {
            const visibility = geminiVisibility(db, scope)
            for (; offset < end && writtenBytes + bytes < readChunk; offset++) {
              const row = rows[offset]!
              attempted++
              bytes += Buffer.byteLength(row.text)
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
                batch,
                accept,
              )
            }
          })
          mergeReport(totals, batch)
        } finally {
          written += attempted
          writtenBytes += bytes
          if (written === writeBatch || writtenBytes >= readChunk) {
            written = 0
            writtenBytes = 0
            yield
          }
        }
      }
      current.set(file, observed)
    } catch {
      totals.failed++
    }
  }
  prior.clear()
  for (const [file, observed] of current) prior.set(file, observed)
}

export function scanGeminiProfile(db: DatabaseSync, options: ImportOptions, accept: Accept) {
  const totals = newReport()
  drain(scan(db, options, accept, new Map(), totals, selection(db, options), {}))
  return totals
}

export function watchGeminiProfile(
  db: DatabaseSync,
  options: ImportOptions,
  accept: Accept,
  onReport: (result: WatchReport) => void,
  intervalMs = 1500,
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 100) throw new Error('Invalid poll interval')
  const prior = new Map<string, string>()
  const discovery: Discovery = {}
  let selected: ReturnType<typeof selection> | undefined
  let active: ReturnType<typeof scan> | undefined
  let next: NodeJS.Immediate | undefined
  let stopped = false
  function run() {
    if (stopped || active) return
    const totals = newReport()
    try {
      selected ??= selection(db, options)
    } catch {
      onReport({ unavailable: true })
      return
    }
    const work = scan(db, options, accept, prior, totals, selected, discovery)
    active = work
    let scanning = false
    function advance() {
      if (stopped) return
      let result: WatchReport = totals
      try {
        if (!work.next().done) {
          if (!scanning) {
            scanning = true
            onReport({ scanning: true })
          }
          if (!stopped) next = setImmediate(advance)
          return
        }
      } catch {
        result = { unavailable: true, added: totals.added, updated: totals.updated }
      }
      active = undefined
      onReport(result)
    }
    advance()
  }
  run()
  const timer = setInterval(run, intervalMs)
  return () => {
    stopped = true
    clearInterval(timer)
    clearImmediate(next)
    active?.return(undefined)
    active = undefined
    next = undefined
  }
}
