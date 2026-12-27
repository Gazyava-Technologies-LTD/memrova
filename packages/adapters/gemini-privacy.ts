import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ExportRecord } from './exports.js'
import { hash, type ImportOptions } from './shared.js'

export function geminiScope(options: ImportOptions, root: string) {
  return hash('gemini-cli', options.profile, root)
}

export function prepareGeminiVisibility(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS import_gemini_profiles (
      id TEXT PRIMARY KEY, since INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS import_gemini_visibility (
      id TEXT PRIMARY KEY, held INTEGER NOT NULL, through INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS import_gemini_future (
      scope TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(scope,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS import_gemini_observed (
      scope TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    ) STRICT;
  `)
}

export function geminiTimestamp(row: ExportRecord) {
  return typeof row.time === 'string' ? Date.parse(row.time) : Number.NaN
}

function fingerprint(scope: string, row: ExportRecord) {
  const id = hash(row.conversation, row.key)
  return [id, hash(scope, id, row.role, geminiTimestamp(row), row.text)] as const
}

// Inspect private state while holding the transaction that will accept the records.
export function geminiVisibility(db: DatabaseSync, scope: string) {
  const state = db.prepare('SELECT held, through FROM import_gemini_visibility WHERE id=?').get(scope)
  const future = db.prepare('SELECT 1 FROM import_gemini_future WHERE scope=? AND id=?')
  const hold = db.prepare('INSERT OR IGNORE INTO import_gemini_future VALUES(?,?)')
  const observed = db.prepare('SELECT 1 FROM import_gemini_observed WHERE scope=? AND id=? AND digest=?')
  const remember = db.prepare(`
    INSERT INTO import_gemini_observed(scope, id, digest) VALUES (?, ?, ?)
    ON CONFLICT(scope, id) DO UPDATE SET digest=excluded.digest WHERE digest<>excluded.digest
  `)
  return {
    // Already-written future timestamps cannot prove that a message was
    // created after activation. Keep them available for explicit imports.
    future(row: ExportRecord, now: number) {
      const id = hash(row.conversation, row.key)
      if (geminiTimestamp(row) > now) hold.run(scope, id)
      return !!future.get(scope, id)
    },
    hidden(row: ExportRecord) {
      if (state?.held) return true
      if (typeof state?.through !== 'number') return false
      const time = geminiTimestamp(row)
      return (
        !Number.isFinite(time) || (time <= state.through && !observed.get(scope, ...fingerprint(scope, row)))
      )
    },
    remember(row: ExportRecord) {
      remember.run(scope, ...fingerprint(scope, row))
    },
  }
}

export function geminiExportVisibility(db: DatabaseSync, options: ImportOptions) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='import_gemini_visibility'").get()) return
  const roots = new Set([resolve(options.root), realpathSync(options.root)])
  const views = [...roots].map((root) => geminiVisibility(db, geminiScope(options, root)))
  return { hidden: (row: ExportRecord) => views.some((view) => view.hidden(row)) }
}
