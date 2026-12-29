import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import { attachmentVersion, connect, file, storageVersion, validProject } from '../database/index.js'
import { deletionJournal, reconcileRestore } from '../sync/index.js'
import { idSchema } from '../sync/protocol.js'
import { digest, json, publish, read } from './files.js'

export const projectSchema = z.string().regex(validProject)
export const hashSchema = z.string().regex(/^[a-f0-9]{64}$/)
const lineageFile = '.memrova-lineage'
export const boundary = z.strictObject({
  project: projectSchema.nullable(),
  epoch: z.uuid().nullable(),
  sequence: z.int().nonnegative(),
})
export const journalSchema = z.strictObject({
  format: z.literal('memrova-deletions'),
  version: z.literal(1),
  source: z.uuid(),
  createdAt: z.iso.datetime(),
  streams: z.array(boundary.extend({ ids: z.array(idSchema) })).min(1),
})
export type Journal = z.infer<typeof journalSchema>
export type Boundary = z.infer<typeof boundary>
export const streamName = (project: string | null) => (project === null ? 'global' : 'project:' + project)

export function lineage(home: string, known?: string) {
  const path = join(home, lineageFile)
  if (!existsSync(path)) publish(path, json(known ?? randomUUID()))
  const id = z.uuid().parse(JSON.parse(read(path, 128).toString('utf8')))
  if (known && known !== id) throw new Error('Storage lineage differs from recovery data')
  return id
}

export function withDatabase<T>(
  home: string,
  project: string | null,
  use: (db: DatabaseSync) => T,
  readOnly = true,
) {
  const path = file(home, project ?? undefined)
  if (!lstatSync(path).isFile()) throw new Error('Missing or invalid storage database')
  const db = connect(path, false, readOnly).db
  try {
    return use(db)
  } finally {
    db.close()
  }
}

export function projectList(home: string) {
  return withDatabase(home, null, (db) =>
    db
      .prepare('SELECT id FROM projects ORDER BY id')
      .all()
      .map((row) => projectSchema.parse(row.id)),
  )
}

export function measure(db: DatabaseSync, project: string | null): Boundary {
  storageVersion(db, project !== null)
  const rows = db.prepare('SELECT stream,epoch,sequence FROM sync_streams').all()
  if (rows.length === 0) return { project, epoch: null, sequence: 0 }
  if (rows.length !== 1 || rows[0].stream !== streamName(project))
    throw new Error('Database stream does not match project')
  return boundary.parse({
    project,
    epoch: rows[0].epoch,
    sequence: rows[0].sequence,
  })
}

export function checkDatabase(db: DatabaseSync, project: string | null) {
  const result = measure(db, project)
  if (
    db
      .prepare('PRAGMA integrity_check')
      .all()
      .some((row) => row.integrity_check !== 'ok') ||
    db.prepare('PRAGMA foreign_key_check').get()
  )
    throw new Error('Database integrity check failed')
  const stream = streamName(project)
  for (const table of [
    'messages',
    'sync_revisions',
    'sync_tombstones',
    'sync_heads',
    'sync_conflicts',
    'sync_sources',
  ]) {
    if (db.prepare(`SELECT 1 FROM ${table} WHERE stream<>? LIMIT 1`).get(stream)) {
      throw new Error('Database contains data from another stream')
    }
  }
  const badSequence = db.prepare(`SELECT server_seq FROM sync_revisions WHERE server_seq>? OR server_seq<1
    UNION ALL SELECT server_seq FROM sync_tombstones WHERE server_seq>? OR server_seq<1
    UNION ALL SELECT r.server_seq FROM sync_revisions r JOIN sync_tombstones t USING(stream,server_seq) LIMIT 1`)
  if (badSequence.get(result.sequence, result.sequence)) throw new Error('Database sequence is inconsistent')
  const dangling = db.prepare(`SELECT 1 FROM sync_sources s
    WHERE NOT EXISTS(SELECT 1 FROM sync_heads h WHERE h.stream=s.stream AND h.entity_id=s.source_id)
      OR NOT EXISTS(SELECT 1 FROM sync_heads h WHERE h.stream=s.stream AND h.entity_id=s.entity_id) LIMIT 1`)
  if (dangling.get()) throw new Error('Database contains unresolved revision links')
  const schema = storageVersion(db, project !== null)
  if (schema === attachmentVersion) {
    for (const row of db.prepare('SELECT stream, sha256, content FROM attachments').iterate()) {
      if (row.stream !== stream || !(row.content instanceof Uint8Array) || digest(row.content) !== row.sha256)
        throw new Error('Attachment integrity check failed')
    }
  }
  return { ...result, schema }
}

export function supportedStorage(home: string) {
  const blobs = join(home, 'blobs')
  if (existsSync(blobs) && (!lstatSync(blobs).isDirectory() || readdirSync(blobs).length !== 0)) {
    throw new Error('This archive format cannot verify untracked blobs')
  }
  const projects = projectList(home)
  const known = new Set(projects.map((id) => id + '.db'))
  const projectsPath = join(home, 'projects')
  if (!lstatSync(projectsPath).isDirectory()) throw new Error('Invalid project storage directory')
  if (readdirSync(projectsPath).some((name) => name.endsWith('.db') && !known.has(name))) {
    throw new Error('Project storage contains an uncatalogued database')
  }
  return [null, ...projects]
}

export function readJournal(value: unknown) {
  const journal = journalSchema.parse(value)
  if (
    journal.streams[0].project !== null ||
    new Set(journal.streams.map((item) => item.project)).size !== journal.streams.length ||
    journal.streams.some(
      (item) =>
        new Set(item.ids).size !== item.ids.length || (!item.epoch && (item.sequence || item.ids.length)),
    )
  ) {
    throw new Error('Invalid deletion journal streams')
  }
  return journal
}

export function collectJournal(home: string, source: string, fullCheck = true): Journal {
  const streams = supportedStorage(home).map((project) =>
    withDatabase(home, project, (db) => {
      const stream = measure(db, project)
      if (fullCheck) checkDatabase(db, project)
      return { ...stream, ids: deletionJournal(db, streamName(project)).ids }
    }),
  )
  return {
    format: 'memrova-deletions',
    version: 1,
    source,
    createdAt: new Date().toISOString(),
    streams,
  }
}

export function matchJournal(source: string, createdAt: string, streams: Boundary[], journal: Journal) {
  const current = new Map(journal.streams.map((item) => [item.project, item]))
  if (source !== journal.source || Date.parse(journal.createdAt) < Date.parse(createdAt)) {
    throw new Error('Deletion journal is stale or belongs to different storage')
  }
  for (const stream of streams) {
    const entry = current.get(stream.project)
    if (!entry || entry.sequence < stream.sequence)
      throw new Error('Deletion journal is missing or behind a stream')
  }
}

export function applyJournal(home: string, journal: Journal) {
  for (const { project, ids, sequence } of journal.streams) {
    withDatabase(
      home,
      project,
      (db) => {
        const stream = streamName(project)
        db.exec('PRAGMA secure_delete=ON')
        reconcileRestore(db, stream, { stream, ids })
        db.prepare('UPDATE sync_streams SET sequence=max(sequence,?) WHERE stream=?').run(sequence, stream)
        db.exec(`INSERT INTO messages_fts(messages_fts) VALUES('optimize');
        INSERT INTO memory_fts(memory_fts) VALUES('optimize'); VACUUM;`)
        if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()!.busy) {
          throw new Error('Recovery database checkpoint is busy')
        }
        checkDatabase(db, project)
      },
      false,
    )
  }
}
