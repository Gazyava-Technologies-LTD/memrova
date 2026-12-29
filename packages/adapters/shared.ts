import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { preparedSql } from '../database/statements.js'
import { atomic as initialize } from '../database/atomic.js'
import { openCodePrivate } from './opencode-policy.js'
import { allowed, redact, type Policy } from './privacy.js'
import { historySchema, reconcileHistoryMessage, slug, type HistoryMessage } from './schema.js'

export type Accept = (message: HistoryMessage) => boolean | void
export interface ImportOptions extends Policy {
  path: string
  importExisting?: boolean
  since?: number
}

type Outcome = 'added' | 'known' | 'updated' | 'excluded' | 'errors'
type Counts = Record<Outcome | 'read', number>
const counts = (): Counts => ({ read: 0, added: 0, known: 0, updated: 0, excluded: 0, errors: 0 })
export function report() {
  return {
    ...counts(),
    bySourceRole: Object.create(null) as Record<string, Counts>,
    from: null as string | null,
    to: null as string | null,
    outsideProject: 0,
    attachmentsSkipped: 0,
    stopped: null as null | 'unknown_format' | 'partial_line' | 'line_limit',
  }
}
export type Report = ReturnType<typeof report>

export function hash(...values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

const projections = new WeakSet<DatabaseSync>()

export function prepareCache(db: DatabaseSync, options: ImportOptions) {
  if (!slug.safeParse(options.profile).success || !options.project || !options.root) {
    throw new Error('Provide an explicit profile name, project and local root')
  }
  const schema = `
    CREATE TABLE IF NOT EXISTS import_seen (
      project TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, origin TEXT NOT NULL,
      PRIMARY KEY (project, id, origin)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS import_denied (id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS import_profile_holds (
      scope TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS import_profile_active_hold
      ON import_profile_holds(scope) WHERE ended IS NULL;
    CREATE INDEX IF NOT EXISTS import_profile_intervals
      ON import_profile_holds(scope,started);
    CREATE TABLE IF NOT EXISTS import_offsets (
      source_key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, signature TEXT NOT NULL,
      seq INTEGER NOT NULL, skip_partial INTEGER NOT NULL, context_pos INTEGER NOT NULL
    ) STRICT;
  `
  if (projections.has(db)) db.exec(schema)
  else initialize(db, () => db.exec(schema))
  if (
    !projections.has(db) &&
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='messages'").get()
  )
    projections.add(db)
}

export function atomic(db: DatabaseSync, work: () => void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    work()
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export interface SourceRecord {
  source: string
  conversation: string
  cwd: string
  key: string
  seq: number
  time: unknown
  completed?: number
  role: string
  kind: HistoryMessage['kind']
  origin: HistoryMessage['origin_type']
  text: string
  branch?: string
  model?: string
  title?: string
  parent?: string
  skip?: boolean
}

export function canonicalSource(name: string) {
  if (name === 'claude' || name === 'claude_code') return 'claude-code'
  return name
}

function metadata(value: unknown) {
  return typeof value === 'string' && !/[\u0000-\u001f]/.test(value) ? redact(value).slice(0, 512) : undefined
}

function timestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const raw = typeof value === 'string' && /^\d{10,13}$/.test(value) ? Number(value) : value
  const date = new Date(typeof raw === 'number' && raw < 1e11 ? raw * 1000 : raw)
  if (Number.isFinite(date.valueOf())) return date.toISOString()
}

// The sink must synchronously store the permitted message and enqueue it on
// this same connection. No raw text, titles or local paths go into the ledger.
export function ingest(
  db: DatabaseSync,
  options: ImportOptions,
  row: SourceRecord,
  result: Report,
  accept: Accept,
  linkedParent?: string,
) {
  const role = historySchema.shape.role.safeParse(row.role)
  const source = slug.safeParse(canonicalSource(row.source))
  const bucket = [source.success ? source.data : 'unknown', role.success ? role.data : 'unknown'].join(':')
  const group = (result.bySourceRole[bucket] ??= counts())
  const finish = (outcome: Outcome) => {
    result.read++
    result[outcome]++
    group.read++
    group[outcome]++
  }
  if (!source.success || !row.conversation || !row.key) return finish('errors')
  const conversation_id = hash(source.data, options.profile, row.conversation)
  const id = hash(conversation_id, row.key)
  const sql = preparedSql(db)
  if (!allowed(options, row.cwd, row.conversation)) {
    result.outsideProject++
    // A project mismatch can be resolved later. A private interval must
    // survive rotation, a second copy, and a later historical import.
    if (options.paused || options.privateMode) {
      sql.run`INSERT OR IGNORE INTO import_denied VALUES (${id})`
    }
    return finish('excluded')
  }
  if (
    row.skip ||
    !row.text.trim() ||
    /<memrova-(?:context|internal)\b/i.test(row.text) ||
    sql.get`SELECT 1 FROM import_denied WHERE id=${id}`
  )
    return finish('excluded')
  const parsed = historySchema.safeParse({
    id,
    conversation_id,
    source: source.data,
    profile: options.profile,
    native_id: hash(row.conversation),
    native_key: hash(row.key),
    seq: row.seq,
    role: row.role,
    kind: row.kind,
    occurred_at: timestamp(row.time),
    redacted_text: redact(row.text),
    origin_type: row.origin,
    branch: metadata(row.branch),
    model: metadata(row.model),
    title: metadata(row.title),
    parent_id: linkedParent ?? (row.parent ? hash(conversation_id, row.parent) : undefined),
  })
  if (!parsed.success) return finish('errors')
  const value = parsed.data
  if (
    (value.source === 'claude-code' || value.source === 'codex') &&
    sql.get`SELECT 1 FROM import_profile_holds
       WHERE scope=${hash(value.source, options.profile, options.project)}
       AND started<=${Date.parse(value.occurred_at)}
       AND (ended IS NULL OR ended>=${Date.parse(value.occurred_at)}) LIMIT 1`
  ) {
    sql.run`INSERT OR IGNORE INTO import_denied VALUES (${id})`
    return finish('excluded')
  }
  if (value.source === 'opencode' && openCodePrivate(db, options, value.occurred_at, row.completed))
    return finish('excluded')
  if (options.since !== undefined && Date.parse(value.occurred_at) < options.since) return finish('excluded')
  if (!result.from || result.from > value.occurred_at) result.from = value.occurred_at
  if (!result.to || result.to < value.occurred_at) result.to = value.occurred_at
  const digest = hash(value.role, value.redacted_text)
  const projected = projections.has(db)
  const observation = projected
    ? 'v2:' + hash(digest, value.kind, value.branch, value.model, value.title, value.parent_id)
    : digest
  const known = sql.all`SELECT digest, origin FROM import_seen WHERE project=${options.project} AND id=${id}`
  const origin = known.find((prev) => prev.origin === row.origin)
  const projection = projected
    ? sql.get`SELECT payload FROM messages WHERE stream=${'project:' + options.project} AND id=${id}`
    : undefined
  const current: HistoryMessage | undefined = projection && JSON.parse(String(projection.payload))
  const next = current ? reconcileHistoryMessage(current, value) : value
  if (current && next === current && current.redacted_text !== value.redacted_text) return finish('excluded')
  // Keep the last observation per origin so an unchanged conflict variant does
  // not keep entering the outbox after the server returns the canonical value.
  const observed = origin?.digest === observation
  const matchesContent = (entry: (typeof known)[number]) =>
    entry.digest === digest || entry.digest === observation
  const sameWhenUnprojected = origin ? matchesContent(origin) : known.some(matchesContent)
  const same = observed || (current ? next === current : sameWhenUnprojected)
  if (!same && accept(next) === false) return finish('excluded')
  // Existing content digests remain valid for unchanged rows. On a real change
  // also record the metadata needed to distinguish a later, stable replay.
  if (!observed && !(same && origin?.digest === digest))
    sql.run`INSERT INTO import_seen VALUES (${options.project}, ${id}, ${observation}, ${row.origin})
      ON CONFLICT(project,id,origin) DO UPDATE SET digest=excluded.digest WHERE digest<>excluded.digest`
  finish(same ? 'known' : current || known.length ? 'updated' : 'added')
  return id
}
