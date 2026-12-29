import { workerSchema } from './workers.js'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { syncSchema } from '../sync/schema.js'
import { memoryTables } from '../search/schema.js'
import { messageSchema } from './messages.js'
import { attachmentSchema, isAttachmentDatabase } from './attachments.js'

export const validProject = /^[a-z0-9][a-z0-9_-]{0,63}$/
const catalogue = `
CREATE TABLE projects(id TEXT PRIMARY KEY, created_at TEXT NOT NULL) STRICT;
CREATE TABLE owner(id INTEGER PRIMARY KEY CHECK(id=1),salt BLOB NOT NULL, verifier BLOB NOT NULL) STRICT;
CREATE TABLE pairings(id TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE devices(id TEXT PRIMARY KEY,name TEXT NOT NULL,digest TEXT UNIQUE,version TEXT NOT NULL,
  last_seen TEXT NOT NULL, revoked_at TEXT) STRICT;
`
export function transaction<T>(db: DatabaseSync, work: () => T) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}

export function connect(path: string, vectors = true, readOnly = false) {
  if (existsSync(path) && !lstatSync(path).isFile()) throw new Error('Invalid database path')
  const db = new DatabaseSync(path, { allowExtension: vectors, readOnly, timeout: 5000 })
  let vectorVersion: string | null = null
  try {
    if (vectors) {
      try {
        createRequire(import.meta.url)('sqlite-vec').load(db)
        vectorVersion = String(db.prepare('SELECT vec_version() v').get()!.v)
      } catch {
        /* FTS is independent of the optional extension. */
      } finally {
        db.enableLoadExtension(false)
      }
    }
    db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON')
    return { db, vectorVersion }
  } catch (e) {
    db.close()
    throw e
  }
}

export function directory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory()) throw new Error('Expected private directory')
  return path
}

export function file(home: string, id?: string) {
  if (id === undefined) return join(home, 'global.db')
  if (!validProject.test(id)) throw new Error('Invalid project ID')
  return join(home, 'projects', id + '.db')
}

const migrations = [
  (global: boolean) => messageSchema + (global ? catalogue : ''),
  () => syncSchema + memoryTables,
  (global: boolean) =>
    global
      ? 'CREATE TABLE login_tickets(digest TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;'
      : 'SELECT 1;',
  (global: boolean) => (global ? workerSchema : 'SELECT 1;'),
] as const
export const databaseVersion = migrations.length
export const attachmentVersion = 5

// Schema 5 is opt-in per project. Opening older storage, including a
// restored v4 snapshot, must not silently change its rollback boundary.
export function storageVersion(
  db: DatabaseSync,
  isProject: boolean,
): typeof databaseVersion | typeof attachmentVersion {
  const version = db.prepare('PRAGMA user_version').get()!.user_version
  if (version === attachmentVersion && isProject && isAttachmentDatabase(db)) return attachmentVersion
  if (
    version === databaseVersion &&
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='attachments'").get()
  )
    return databaseVersion
  throw new Error('Unsupported database schema')
}

export function enableAttachments(db: DatabaseSync) {
  if (!db.isTransaction || db.prepare("SELECT 1 FROM sqlite_schema WHERE name IN ('projects','owner')").get())
    throw new Error('An exclusive project transaction is required')
  if (storageVersion(db, true) === attachmentVersion) return
  db.exec(attachmentSchema)
  db.exec('PRAGMA user_version=' + attachmentVersion)
}

export function migrateFile(home: string, id?: string) {
  const path = file(home, id)
  const existing = existsSync(path)
  const { db } = connect(path)
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
    if (version > migrations.length && !(version === attachmentVersion && id && isAttachmentDatabase(db)))
      throw new Error('Newer schema')
    if (version === databaseVersion) storageVersion(db, id !== undefined)
    if (existing && version < migrations.length) {
      const backup = join(directory(join(home, 'backups')), randomUUID() + '.db')
      db.prepare('VACUUM INTO ?').run(backup)
      const snapshot = connect(backup, false, true).db
      try {
        if (snapshot.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok')
          throw new Error('Invalid snapshot')
      } finally {
        snapshot.close()
      }
    }
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
    if (version < migrations.length)
      transaction(db, () => {
        for (const sql of migrations.slice(version)) db.exec(sql(id === undefined))
        db.exec('PRAGMA user_version=' + migrations.length)
      })
    return db
  } catch (e) {
    db.close()
    throw e
  }
}

export function projects(db: DatabaseSync) {
  return db
    .prepare('SELECT id FROM projects ORDER BY id')
    .all()
    .map((row) => String(row.id))
}
export function migrate(home: string, ids: string[] = []) {
  ids.forEach((id) => file(home, id))
  directory(home)
  directory(join(home, 'projects'))
  const db = migrateFile(home)
  try {
    const known = projects(db)
    for (const id of new Set([...known, ...ids])) {
      if (known.includes(id) && !existsSync(file(home, id))) throw new Error('Missing project database')
      migrateFile(home, id).close()
      db.prepare('INSERT OR IGNORE INTO projects VALUES(?,?)').run(id, new Date().toISOString())
    }
  } finally {
    db.close()
  }
}

export function status(home: string) {
  if (!existsSync(file(home))) return { initialized: false }
  const { db, vectorVersion } = connect(file(home), true, true)
  try {
    const databases = [undefined, ...projects(db)].map((id) => {
      const conn = id === undefined ? db : connect(file(home, id), false, true).db
      try {
        // Probe query availability without scanning every FTS document for a count.
        conn
          .prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ? LIMIT 1')
          .get('memrovastatusprobe')
        return {
          id: id ?? null,
          version: conn.prepare('PRAGMA user_version').get()!.user_version,
          messages: conn.prepare('SELECT count(*) n FROM messages').get()!.n,
        }
      } finally {
        if (conn !== db) conn.close()
      }
    })
    return {
      initialized: true,
      sqlite: db.prepare('SELECT sqlite_version() v').get()!.v,
      fts5: true,
      vectorVersion,
      databases,
    }
  } finally {
    db.close()
  }
}
