import { lstatSync, realpathSync, readdirSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { scanLog, type LogOptions } from './log.js'
import { hash, prepareCache, report, type Accept } from './shared.js'

const directories = { codex: ['sessions', 'archived_sessions'], 'claude-code': ['projects'] }

function* transcripts(dir: string, depth = 0): Generator<string> {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) return
  if (depth > 12 || !stat.isDirectory()) throw new Error('Unsupported profile directory')
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* transcripts(path, depth + 1)
    else if (entry.isFile() && /\.jsonl(?:\.gz|\.zst|\.zstd)?$/i.test(entry.name)) yield path
  }
}

export function scanProfile(cache: DatabaseSync, options: LogOptions, accept: Accept) {
  if (!Object.hasOwn(directories, options.source)) throw new Error('Unsupported history source')
  const root = realpathSync(options.path)
  if (!lstatSync(root).isDirectory()) throw new Error('Expected a local profile directory')
  prepareCache(cache, options)
  const key = hash(options.source, options.profile, options.project, root)
  cache.exec(
    'CREATE TABLE IF NOT EXISTS import_profiles (id TEXT PRIMARY KEY, since INTEGER NOT NULL) STRICT',
  )
  const baseline = cache.prepare('SELECT since FROM import_profiles WHERE id=?').get(key)
  const since = Number(baseline?.since ?? Date.now())
  const totals = { ...report(), files: 0, failed: 0, partial: 0, blocked: 0 }
  for (const sub of directories[options.source]) {
    for (const path of transcripts(join(root, sub))) {
      totals.files++
      try {
        const part = scanLog(
          cache,
          {
            ...options,
            path,
            // Newly discovered transcripts may be copied from an older profile.
            // Consent to future collection does not cover those older events.
            since: options.importExisting || !baseline ? undefined : since,
          },
          accept,
        )
        if (part.stopped === 'partial_line') totals.partial++
        else if (part.stopped) totals.blocked++
        if (!totals.stopped || totals.stopped === 'partial_line')
          totals.stopped = part.stopped ?? totals.stopped
        for (const counter of [
          'read',
          'added',
          'known',
          'updated',
          'errors',
          'excluded',
          'outsideProject',
          'attachmentsSkipped',
        ] as const) {
          totals[counter] += part[counter]
        }
        if (part.from && (!totals.from || totals.from > part.from)) totals.from = part.from
        if (part.to && (!totals.to || totals.to < part.to)) totals.to = part.to
        for (const [label, row] of Object.entries(part.bySourceRole)) {
          const previous = totals.bySourceRole[label]
          if (!previous) totals.bySourceRole[label] = row
          else for (const k of Object.keys(row) as Array<keyof typeof row>) previous[k] += row[k]
        }
      } catch {
        // Never include file names, raw parser exceptions or event text here.
        totals.failed++
      }
    }
  }
  cache.prepare('INSERT OR IGNORE INTO import_profiles VALUES (?,?)').run(key, since)
  return totals
}

export type ProfileReport = ReturnType<typeof scanProfile>
export type WatchReport =
  | ProfileReport
  | { scanning: true }
  | { unavailable: true; added?: number; updated?: number }

// File events accelerate polling. A missing watcher is not a missing cursor.
// The caller owns the cache and must stop this loop before closing it.
export function watchProfile(
  cache: DatabaseSync,
  options: LogOptions,
  accept: Accept,
  onReport: (result: ProfileReport | { unavailable: true }) => void,
  intervalMs = 1500,
  isolated = false,
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 100) throw new Error('Invalid poll interval')
  // An absent profile cannot advance its file cursor. Commit the hold before
  // touching the filesystem so late files and separate imports honor it too.
  prepareCache(cache, options)
  const scope = hash(options.source, options.profile, options.project)
  if (options.paused || options.privateMode)
    cache
      .prepare('INSERT OR IGNORE INTO import_profile_holds(scope,started) VALUES(?,?)')
      .run(scope, Date.now())
  else
    cache
      .prepare('UPDATE import_profile_holds SET ended=max(started,?) WHERE scope=? AND ended IS NULL')
      .run(Date.now(), scope)
  let active = true
  const run = () => {
    if (!active) return
    let report
    try {
      if (
        isolated &&
        (realpathSync(options.path) !== options.path || realpathSync(options.root) !== options.root)
      )
        throw new Error('Profile or root changed')
      report = scanProfile(cache, options, accept)
    } catch {
      onReport({ unavailable: true })
      return
    }
    onReport(report)
  }
  if (isolated) run()
  else onReport(scanProfile(cache, options, accept))
  const timer = setInterval(run, intervalMs)
  const watchers: FSWatcher[] = []
  let pending: NodeJS.Timeout | undefined
  for (const dir of directories[options.source]) {
    try {
      const watcher = watch(join(options.path, dir), { recursive: true }, () => {
        pending ??= setTimeout(() => {
          pending = undefined
          run()
        }, 100)
      })
      watcher.on('error', () => watcher.close())
      watchers.push(watcher)
    } catch {
      /* The next scheduled scan also finds directories created after start. */
    }
  }
  return () => {
    active = false
    clearTimeout(pending)
    clearInterval(timer)
    for (const watcher of watchers) watcher.close()
  }
}
