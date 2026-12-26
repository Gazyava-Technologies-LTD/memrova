import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { migrate, transaction } from '../database/index.js'
import { eventSchema, type Event } from '../sync/protocol.js'
import { materialize, parseRow } from '../sync/store.js'
import { digest, freshDirectory, json, maximumBytes, read, separate, write } from './files.js'
import { acquireWriter } from './lock.js'
import { loadJournal } from './server.js'
import {
  applyJournal,
  boundary,
  checkDatabase,
  hashSchema,
  lineage,
  matchJournal,
  streamName,
  supportedStorage,
  withDatabase,
} from './storage.js'

const manifestSchema = z.strictObject({
  format: z.literal('memrova-portable'),
  version: z.literal(1),
  source: z.uuid(),
  createdAt: z.iso.datetime(),
  streams: z
    .array(
      boundary.extend({
        sha256: hashSchema,
        events: z.int().nonnegative(),
        projectCreatedAt: z.iso.datetime().nullable(),
      }),
    )
    .min(1),
})
const receiptSchema = z.strictObject({
  manifest: hashSchema,
  journal: hashSchema,
})
const receiptFile = '.memrova-import'

function streamDirectory(path: string, project: string | null) {
  return project === null ? join(path, 'global') : join(path, 'projects', project)
}

function filesAre(path: string, expected: string[]) {
  if (
    !lstatSync(path).isDirectory() ||
    JSON.stringify(readdirSync(path).sort()) !== JSON.stringify(expected.sort())
  ) {
    throw new Error('Unexpected portable bundle files')
  }
}

function eventList(data: Buffer, limit: number, count: number) {
  const lines = data.length ? data.toString('utf8').split('\n') : []
  if (lines.length && lines.pop() !== '') throw new Error('Invalid portable event file')
  if (lines.length !== count) throw new Error('Portable event count differs')
  let sequence = 0
  return lines.map((line) => {
    const event = eventSchema.parse(JSON.parse(line))
    if (event.server_seq <= sequence || event.server_seq > limit)
      throw new Error('Invalid portable event sequence')
    sequence = event.server_seq
    return event
  })
}

export function exportData(home: string, target: string) {
  separate(home, target)
  const release = acquireWriter(home)
  try {
    const projects = supportedStorage(home)
    const source = lineage(home)
    const dates = withDatabase(
      home,
      null,
      (db) =>
        new Map(
          db
            .prepare('SELECT id,created_at FROM projects')
            .all()
            .map((row) => [row.id, row.created_at]),
        ),
    )
    return freshDirectory(target, () => {
      mkdirSync(join(target, 'projects'), { mode: 0o700 })
      let total = 0
      const streams = projects.map((project) =>
        withDatabase(home, project, (db) => {
          const { schema: _schema, ...stream } = checkDatabase(db, project)
          if (
            db
              .prepare(
                `SELECT 1 FROM messages m LEFT JOIN sync_heads h ON h.stream=m.stream AND h.entity_id=m.id
            WHERE h.entity_id IS NULL LIMIT 1`,
              )
              .get()
          )
            throw new Error('Portable export requires versioned messages')
          const revisions = db.prepare('SELECT * FROM sync_revisions ORDER BY server_seq').all().map(parseRow)
          const deleted = db
            .prepare('SELECT entity_id,server_seq,deleted_at FROM sync_tombstones')
            .all()
            .map((row) => ({ kind: 'deleted' as const, ...row }))
          const events = [...revisions, ...deleted]
            .map((event) => eventSchema.parse(event))
            .sort((left, right) => left.server_seq - right.server_seq)
          const contents = Buffer.from(events.map((event) => JSON.stringify(event) + '\n').join(''))
          total += contents.length
          if (total > maximumBytes) throw new Error('Storage exceeds the export size limit')
          const directory = streamDirectory(target, project)
          mkdirSync(directory, { mode: 0o700 })
          write(join(directory, 'events.jsonl'), contents)
          return {
            ...stream,
            sha256: digest(contents),
            events: events.length,
            projectCreatedAt: project === null ? null : dates.get(project),
          }
        }),
      )
      const manifest = manifestSchema.parse({
        format: 'memrova-portable',
        version: 1,
        source,
        createdAt: new Date().toISOString(),
        streams,
      })
      write(join(target, 'manifest.json'), json(manifest))
      return manifest
    })
  } finally {
    release()
  }
}

function readBundle(bundle: string) {
  filesAre(bundle, ['global', 'manifest.json', 'projects'])
  const raw = read(join(bundle, 'manifest.json'), 4 * 1024 * 1024)
  const manifest = manifestSchema.parse(JSON.parse(raw.toString('utf8')))
  if (
    manifest.streams[0].project !== null ||
    new Set(manifest.streams.map((item) => item.project)).size !== manifest.streams.length ||
    manifest.streams.some((item) => (item.project === null) !== (item.projectCreatedAt === null))
  ) {
    throw new Error('Invalid portable stream list')
  }
  filesAre(
    join(bundle, 'projects'),
    manifest.streams.flatMap((item) => (item.project === null ? [] : [item.project])),
  )
  let total = 0
  const streams = manifest.streams.map((stream) => {
    const directory = streamDirectory(bundle, stream.project)
    filesAre(directory, ['events.jsonl'])
    const data = read(join(directory, 'events.jsonl'))
    total += data.length
    if (total > maximumBytes) throw new Error('Storage exceeds the export size limit')
    if (digest(data) !== stream.sha256) throw new Error('Portable event checksum mismatch')
    return { ...stream, data: eventList(data, stream.sequence, stream.events) }
  })
  return { manifest, streams, checksum: digest(raw) }
}

function replay(target: string, project: string | null, events: Event[], sequence: number) {
  withDatabase(
    target,
    project,
    (db) =>
      transaction(db, () => {
        const stream = streamName(project)
        for (const event of events) materialize(db, stream, event)
        db.prepare(
          'INSERT INTO sync_streams(stream,epoch,cursor_key,sequence) VALUES(?,?,randomblob(32),?)',
        ).run(stream, randomUUID(), sequence)
      }),
    false,
  )
}

export function importData(bundle: string, target: string, trusted?: { path: string; key: Uint8Array }) {
  if (!trusted) throw new Error('A current authenticated source deletion journal is required')
  separate(bundle, target)
  const journal = loadJournal(trusted.path, trusted.key)
  const { manifest, streams, checksum } = readBundle(bundle)
  matchJournal(manifest.source, manifest.createdAt, streams, journal)
  const receipt = { manifest: checksum, journal: digest(json(journal)) }
  if (existsSync(target)) {
    const release = acquireWriter(target)
    try {
      const previous = receiptSchema.parse(JSON.parse(read(join(target, receiptFile), 1024).toString('utf8')))
      if (previous.manifest !== receipt.manifest || previous.journal !== receipt.journal) {
        throw new Error('Import target already contains storage')
      }
      lineage(target, manifest.source)
      return { imported: false, databases: streams.length }
    } finally {
      release()
    }
  }
  return freshDirectory(target, () => {
    migrate(
      target,
      journal.streams.flatMap((item) => (item.project === null ? [] : [item.project])),
    )
    for (const stream of streams) {
      replay(target, stream.project, stream.data, stream.sequence)
      if (stream.project !== null) {
        withDatabase(
          target,
          null,
          (db) =>
            db
              .prepare('UPDATE projects SET created_at=? WHERE id=?')
              .run(stream.projectCreatedAt, stream.project),
          false,
        )
      }
    }
    applyJournal(target, journal)
    lineage(target, manifest.source)
    write(join(target, receiptFile), json(receipt))
    return { imported: true, databases: streams.length }
  })
}
