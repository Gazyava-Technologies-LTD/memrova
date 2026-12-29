import { lstatSync, realpathSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname, isAbsolute, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openCodeV1 } from './exports.js'
import { fileStamp } from './file-stamp.js'
import { openCodeV2 } from './opencode-v2.js'
import { openCodeScope } from './opencode-policy.js'
import { allowed } from './privacy.js'
import { object } from './records.js'
import {
  atomic,
  hash,
  ingest,
  prepareCache,
  report,
  type Accept,
  type ImportOptions,
  type SourceRecord,
} from './shared.js'
import type { ProfileReport, WatchReport } from './profile.js'

const migrations = {
  '1.19.6': '20260622202450_simplify_session_input',
  '2.6.7': '20261220221803_clear_env_secret',
}
type Version = keyof typeof migrations
export function openCodeVersion(value: unknown): value is Version {
  return value === '1.19.6' || value === '2.6.7'
}
export interface OpenCodeOptions extends ImportOptions {
  harnessVersion: Version
}

const maxBytes = 4 * 1024 * 1024
const reconcileMs = 60_000
const maxScopeChecks = 256
type Pending = Map<string, Map<string, number>>
type SessionScope = { directory: string; conversation: string; access: 'outside' | 'hidden' | 'read' }
type ScanState = {
  recentSince?: number
  previous?: Pending
  pending: Pending
  futureAt?: number
  scopes?: SessionScope[]
}

// Bound the fast path even when an abandoned response never completes.
// Additional incomplete rows are picked up by the periodic full scan.
function partial(state: ScanState, totals: ProfileReport, conversation: string, key: string, seq: number) {
  if (++totals.partial > 256) return
  let pending = state.pending.get(conversation)
  if (!pending) {
    pending = new Map()
    state.pending.set(conversation, pending)
  }
  pending.set(key, seq)
}

function authorize(db: DatabaseSync, options: OpenCodeOptions, now: number) {
  if (!openCodeVersion(options.harnessVersion) || options.importExisting || !isAbsolute(options.path))
    throw new RangeError(
      'Select OpenCode 1.19.6 or 2.6.7 and the absolute database path. Import history separately.',
    )
  if (realpathSync(options.root) !== options.root)
    throw new RangeError('Choose a canonical project directory')
  prepareCache(db, options)
  const scope = openCodeScope(options)
  const source = hash('opencode', scope, options.path, options.harnessVersion)
  db.exec(`CREATE TABLE IF NOT EXISTS import_oc_sources(
    source TEXT PRIMARY KEY, since INTEGER NOT NULL, snapshot INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS import_oc_existing(
    source TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(source,id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS import_oc_private(
    scope TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER,
    PRIMARY KEY (scope,started)
  ) STRICT;`)
  // Commit permission boundaries before attempting to open a busy, missing
  // or not-yet-created profile. A private window survives a daemon restart.
  let first = false
  atomic(db, () => {
    first = !!db
      .prepare('INSERT OR IGNORE INTO import_oc_sources VALUES(?,?,?)')
      .run(source, now, lstatSync(options.path, { throwIfNoEntry: false }) ? 1 : 0).changes
    if (options.privateMode || options.paused)
      db.prepare(
        `INSERT OR IGNORE INTO import_oc_private
        SELECT ?,?,NULL WHERE NOT EXISTS (SELECT 1 FROM import_oc_private WHERE scope=? AND ended IS NULL)`,
      ).run(scope, now, scope)
    else db.prepare('UPDATE import_oc_private SET ended=? WHERE scope=? AND ended IS NULL').run(now, scope)
  })
  const permit = db.prepare('SELECT since,snapshot FROM import_oc_sources WHERE source=?').get(source)!
  return { first, id: source, since: Number(permit.since), snapshot: !!permit.snapshot }
}

// If the database existed on first selection, timestamp alone is insufficient.
// An immediate snapshot can exclude every existing ID. After a read failure,
// honor the original time boundary and skip equal and still-future IDs.
// Only the live path consumes this baseline. Explicit imports remain possible.
function baseline(
  db: DatabaseSync,
  input: DatabaseSync,
  options: OpenCodeOptions,
  permit: ReturnType<typeof authorize>,
  now: number,
) {
  if (permit.snapshot)
    atomic(db, () => {
      const table = options.harnessVersion === '2.6.7' ? 'session_message' : 'message'
      const remember = db.prepare('INSERT OR IGNORE INTO import_oc_existing VALUES(?,?)')
      const rows = input.prepare(`SELECT session_id,id FROM ${table} WHERE time_created=? OR time_created>?`)
      for (const row of rows.iterate(permit.since, permit.first ? permit.since : now))
        remember.run(permit.id, hash(row.session_id, row.id))
      db.prepare('UPDATE import_oc_sources SET snapshot=0 WHERE source=?').run(permit.id)
    })
  return new Set(
    db
      .prepare('SELECT id FROM import_oc_existing WHERE source=?')
      .all(permit.id)
      .map((r) => r.id),
  )
}

function stamp(path: string) {
  let liveWal = false
  const stats = [path, path + '-wal', path + '-shm', path + '-journal'].map((name, i) => {
    const stat = lstatSync(name, { bigint: true, throwIfNoEntry: false })
    if (!stat && i > 0) return ''
    if (!stat?.isFile() || realpathSync(name) !== name) throw Error('Choose a regular OpenCode database')
    if (i === 1) liveWal = stat.size > 0n
    return i === 2 ? '' : fileStamp(stat)
  })
  return { files: stats.join(':'), liveWal }
}

function inRoot(root: string, directory: string) {
  if (!isAbsolute(directory)) return false
  try {
    const path = relative(root, realpathSync(directory))
    return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
  } catch {
    return false
  }
}

function sessionAccess(options: OpenCodeOptions, root: string, directory: string, conversation: string) {
  if (!inRoot(root, directory)) return 'outside'
  return allowed(options, directory, conversation) ? 'read' : 'hidden'
}

function rememberScope(state: ScanState, scope: SessionScope) {
  if (!state.scopes) return
  if (state.scopes.length === maxScopeChecks) state.scopes = undefined
  else state.scopes.push(scope)
}

class UnsupportedLayout extends Error {}

function verify(source: DatabaseSync, version: Version) {
  const modern = version === '2.6.7'
  const tables = modern
    ? ['migration', 'session_v2', 'session_message', 'session_part']
    : ['migration', 'session', 'message', 'part']
  const relation = source.prepare('SELECT type FROM sqlite_schema WHERE name=?')
  if (
    !tables.every((name) => relation.get(name)?.type === 'table') ||
    source.prepare('SELECT max(id) id FROM migration').get()?.id !== migrations[version]
  )
    throw new UnsupportedLayout('Unsupported OpenCode database layout')
}

// The native database is the durable log. The immutable creation boundary
// and per-ID import ledger allow older messages to finish or be corrected
// after newer messages without advancing past an incomplete record.
function* read(
  source: DatabaseSync,
  options: OpenCodeOptions,
  since: number,
  now: number,
  totals: ProfileReport,
  existing: Set<unknown>,
  state: ScanState,
) {
  const modern = options.harnessVersion === '2.6.7'
  const sessions =
    source.prepare(`SELECT id,project_id,directory,time_created,version FROM ${modern ? 'session_v2' : 'session'}
    WHERE parent_id IS NULL AND workspace_id IS NULL AND revert IS NULL
    ${modern ? 'AND fork_session_id IS NULL AND fork_boundary IS NULL' : ''}`)
  const table = modern ? 'session_message' : 'message'
  const fields = `SELECT id,time_created,${modern ? 'type,seq,' : ''}
   CASE WHEN length(cast(data AS blob))<=${maxBytes} THEN data END AS data FROM ${table}`
  const order = `ORDER BY ${modern ? 'seq' : 'time_created,id'}`
  const rows = source.prepare(`${fields} WHERE session_id=? AND time_created>=? ${order}`)
  const pendingRows = source.prepare(`${fields} WHERE session_id=? AND id IN (SELECT value FROM json_each(?))
    AND time_created>=? AND time_created<? ${order}`)
  const recent = Math.max(since, state.recentSince ?? 0)
  const previous = source.prepare(`SELECT count(*) n FROM ${table} WHERE session_id=? AND time_created<?`)
  const moved = modern
    ? source.prepare("SELECT 1 FROM session_message WHERE session_id=? AND type='location-switched' LIMIT 1")
    : null
  const parts = source.prepare(`SELECT ${modern ? 'ordinal,type' : 'id'},session_id,
    CASE WHEN length(cast(data AS blob))<=${maxBytes} THEN data END AS data
    FROM ${modern ? 'session_part' : 'part'} WHERE message_id=? ORDER BY ${modern ? 'ordinal' : 'id'} LIMIT 2049`)
  const root = realpathSync(options.root)
  // Give skipped rows and sessions a budget as well as accepted messages.
  let inspected = 0
  for (const s of sessions.iterate()) {
    if (++inspected % 128 === 0) yield undefined
    if (typeof s.directory !== 'string') continue
    const directory = s.directory
    const conversation = typeof s.id === 'string' ? s.id : ''
    const access = sessionAccess(options, root, directory, conversation)
    if (access === 'outside') {
      rememberScope(state, { directory, conversation, access })
      continue
    }
    if (s.version !== options.harnessVersion || typeof s.id !== 'string' || !s.id || !s.project_id) {
      totals.blocked++
      continue
    }
    if (moved?.get(s.id)) continue
    rememberScope(state, { directory, conversation, access })
    let index = modern ? 0 : Number(previous.get(conversation, recent)?.n)
    const prior = state.previous?.get(conversation)
    function* candidates() {
      if (prior?.size)
        yield* pendingRows.iterate(conversation, JSON.stringify([...prior.keys()]), since, recent)
      yield* rows.iterate(conversation, recent)
    }
    try {
      for (const m of candidates()) {
        if (++inspected % 128 === 0) yield undefined
        if (typeof m.id !== 'string' || !m.id) throw Error()
        const key = m.id
        const seq = modern ? Number(m.seq) : Number(m.time_created) < recent ? prior?.get(key) : index++
        if (seq === undefined || !Number.isSafeInteger(seq) || seq < 0) throw Error()
        if (existing.size && existing.has(hash(conversation, key))) continue
        if (access === 'hidden') {
          yield { denied: hash(hash('opencode', options.profile, conversation), key) }
          continue
        }
        if (Number(m.time_created) > now) {
          state.futureAt = Math.min(state.futureAt ?? Infinity, Number(m.time_created))
          partial(state, totals, conversation, key, seq)
          continue
        }
        if (!m.data || typeof m.data !== 'string') throw Error()
        const data = object(JSON.parse(m.data))
        const role = modern ? m.type : data.role
        if (modern && role !== 'assistant' && role !== 'user') {
          if (
            ![
              'idle',
              'agent-switched',
              'model-switched',
              'synthetic',
              'system',
              'skill',
              'shell',
              'compaction',
            ].includes(String(role))
          )
            throw Error()
          continue
        }
        const time = object(data.time)
        if (time.created !== m.time_created || typeof time.created !== 'number') throw Error()
        if (role === 'assistant') {
          if (data.error != null || data.finish === 'content-filter') continue
          if (time.completed == null) {
            partial(state, totals, conversation, key, seq)
            continue
          }
          if (!Number.isSafeInteger(time.completed) || Number(time.completed) < time.created) throw Error()
        }
        const blocks: Record<string, unknown>[] = []
        let bytes = Buffer.byteLength(m.data)
        if (!modern || role === 'assistant') {
          for (const p of parts.iterate(key)) {
            if (p.session_id !== conversation || typeof p.data !== 'string' || blocks.length >= 2048)
              throw Error()
            bytes += Buffer.byteLength(p.data)
            if (bytes > maxBytes) throw Error()
            const block = object(JSON.parse(p.data))
            if (modern && (block.type !== p.type || p.ordinal !== blocks.length)) throw Error()
            blocks.push(modern ? block : { ...block, id: p.id, sessionID: conversation, messageID: key })
          }
        }
        if (modern && blocks.length) {
          if (!Array.isArray(data.content) || data.content.length !== 0) throw Error()
          data.content = blocks
        }
        const info = {
          id: conversation,
          projectID: s.project_id,
          directory: s.directory,
          time: { created: s.time_created },
        }
        const record = modern
          ? openCodeV2(
              {
                info: { ...info, location: { directory: s.directory } },
                messages: [{ ...data, type: role, id: key }],
              },
              totals,
            )[0]
          : openCodeV1(
              {
                info: { ...info, version: s.version },
                messages: [{ info: { ...data, id: key, sessionID: conversation }, parts: blocks }],
              },
              { ...options, source: 'opencode' },
              totals,
            ).next().value
        if (record && record.cwd)
          yield {
            row: {
              ...record,
              seq,
              cwd: record.cwd,
              source: 'opencode',
              kind: 'text',
              origin: 'log',
            } as SourceRecord,
          }
      }
    } catch {
      totals.blocked++
      totals.stopped = 'unknown_format'
    }
  }
}

export function scanOpenCode(db: DatabaseSync, options: OpenCodeOptions, accept: Accept, now = Date.now()) {
  const totals = newReport()
  const scan = batches(db, options, accept, now, { pending: new Map() }, totals)
  while (!scan.next().done) {
    // The explicit single scan API drains the same iterator synchronously.
  }
  return totals
}

function newReport(): ProfileReport {
  return { ...report(), files: 1, partial: 0, failed: 0, blocked: 0 }
}

// Keep one consistent read snapshot. Only the source transaction may span
// yields. Cache writes and their ledger entries commit together before each yield.
function* batches(
  db: DatabaseSync,
  options: OpenCodeOptions,
  accept: Accept,
  now: number,
  state: ScanState,
  totals: ProfileReport,
  permit = authorize(db, options, now),
) {
  stamp(options.path)
  const source = new DatabaseSync(options.path, { readOnly: true, timeout: 0 })
  let records: ReturnType<typeof read> | undefined
  try {
    source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    verify(source, options.harnessVersion)
    const existing = baseline(db, source, options, permit, now)
    records = read(source, options, permit.since, now, totals, existing, state)
    let done = false
    while (!done) {
      const batch: { denied?: string; row?: SourceRecord }[] = []
      let bytes = 0
      while (batch.length < 64 && bytes < maxBytes) {
        const item = records.next()
        if (item.done) {
          done = true
          break
        }
        if (!item.value) break
        if (item.value.row) bytes += Buffer.byteLength(item.value.row.text)
        batch.push(item.value)
      }
      if (batch.length)
        atomic(db, () => {
          const deny = db.prepare('INSERT OR IGNORE INTO import_denied VALUES(?)')
          for (const entry of batch) {
            if (entry.denied) {
              deny.run(entry.denied)
              totals.read++
              totals.excluded++
              totals.outsideProject++
            } else if (entry.row) ingest(db, options, entry.row, totals, accept)
          }
        })
      if (!done) {
        yield
        if (realpathSync(options.root) !== options.root) throw Error('Project root changed during scan')
      }
    }
  } finally {
    try {
      records?.return()
    } finally {
      source.close()
    }
  }
}

export function watchOpenCode(
  db: DatabaseSync,
  options: OpenCodeOptions,
  accept: Accept,
  onReport: (r: WatchReport) => void,
  intervalMs = 1500,
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 100) throw new RangeError('Invalid poll interval')
  let initial: ReturnType<typeof authorize> | undefined = authorize(db, options, Date.now())
  let previous: Pending | undefined
  let last: string | undefined
  let failure: string | undefined
  let stopped = false
  let refresh = 0
  let verified: { stamp: string; scopes: SessionScope[] } | undefined
  let observer: { files: string; db: DatabaseSync; version: () => number } | undefined
  // A WAL's final write can precede publication of the commit. Compare
  // data_version on the same connection between polls. No read transaction
  // or cursor stays active while waiting for the next poll.
  function closeObserver() {
    observer?.db.close()
    observer = undefined
  }
  function sourceVersion() {
    const { files, liveWal } = stamp(options.path)
    if (!liveWal || files !== observer?.files) closeObserver()
    if (!liveWal) return files
    if (!observer) {
      const source = new DatabaseSync(options.path, { readOnly: true, timeout: 0 })
      try {
        source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
        const read = source.prepare('PRAGMA data_version')
        observer = { files, db: source, version: () => Number(read.get()!.data_version) }
      } catch (error) {
        source.close()
        throw error
      }
    }
    return files + ':' + observer.version()
  }
  let futureAt = Infinity
  let recentSince: number | undefined
  let active: ReturnType<typeof batches> | undefined
  let next: NodeJS.Immediate | undefined
  let requested = false
  function fail(error: unknown, added = 0, updated = 0) {
    active?.return()
    closeObserver()
    active = undefined
    requested = false
    last = undefined
    const reason = error instanceof UnsupportedLayout ? 'unknown_format' : 'unavailable'
    if (failure !== reason || added || updated)
      onReport(
        reason === 'unknown_format'
          ? { ...newReport(), blocked: 1, stopped: 'unknown_format' }
          : { unavailable: true, ...(added || updated ? { added, updated } : {}) },
      )
    failure = reason
  }

  function needsReconciliation(current: string, now: number) {
    if (!last || now >= futureAt) return true
    if (now < refresh) return false
    // The last tail scan does not prove that older records were reconciled.
    // Compare with the last full snapshot and verify its directory permissions.
    if (current !== verified?.stamp) return true
    const root = realpathSync(options.root)
    if (
      root !== options.root ||
      verified.scopes.some(
        ({ directory, conversation, access }) =>
          sessionAccess(options, root, directory, conversation) !== access,
      )
    )
      return true
    refresh = now + reconcileMs
    return false
  }

  function run() {
    if (stopped) return
    if (active) {
      requested = true
      return
    }
    try {
      const permit = initial
      initial = undefined
      const current = sourceVersion()
      const now = Date.now()
      const reconcile = needsReconciliation(current, now)
      if (current === last && !reconcile) return
      const state: ScanState = {
        recentSince: reconcile ? undefined : recentSince,
        previous: reconcile ? undefined : previous,
        pending: new Map(),
        scopes: reconcile ? [] : undefined,
      }
      const totals = newReport()
      const scan = batches(db, options, accept, now, state, totals, permit)
      active = scan
      let scanning = false
      function advance() {
        if (stopped) return
        const { added, updated } = totals
        try {
          if (!scan.next().done) {
            if (!scanning) {
              failure = undefined
              scanning = true
              onReport({ scanning: true })
            }
            next = setImmediate(advance)
            return
          }
        } catch (error) {
          // A failing batch rolls back. Earlier batches have already committed.
          fail(error, added, updated)
          return
        }
        active = undefined
        previous = state.pending
        if (reconcile) {
          refresh = Date.now() + reconcileMs
          verified = state.scopes && !totals.blocked ? { stamp: current, scopes: state.scopes } : undefined
          futureAt = Infinity
        }
        futureAt = Math.min(futureAt, state.futureAt ?? Infinity)
        recentSince = now - 2000
        last = current
        failure = undefined
        onReport(totals)
        if (requested) {
          requested = false
          next = setImmediate(run)
        }
      }
      advance()
    } catch (error) {
      fail(error)
    }
  }
  run()
  const timer = setInterval(run, intervalMs)
  let watcher: FSWatcher | undefined, pending: NodeJS.Timeout | undefined
  try {
    const file = basename(options.path)
    watcher = watch(dirname(options.path), (_event, name) => {
      if (!stopped && (!name || name === file || name === file + '-wal'))
        pending ??= setTimeout(() => {
          pending = undefined
          run()
        }, 80)
    })
    watcher.on('error', () => watcher?.close())
  } catch {
    /* The directory may first appear after startup. */
  }
  return () => {
    stopped = true
    clearInterval(timer)
    clearTimeout(pending)
    clearImmediate(next)
    watcher?.close()
    active?.return()
    closeObserver()
    active = undefined
  }
}
