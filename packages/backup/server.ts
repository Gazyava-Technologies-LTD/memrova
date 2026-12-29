import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { attachmentVersion, databaseVersion, file, migrate, transaction } from '../database/index.js'
import { openSealed, seal } from './crypto.js'
import { freshDirectory, json, publish, publishFile, separate, write } from './files.js'
import {
  describeFile,
  extractDatabase,
  manifestLimit,
  readPrefix,
  sealSnapshot,
  snapshotLimit,
  unsealSnapshot,
  withInput,
} from './snapshot.js'
import { acquireWriter } from './lock.js'
import {
  applyJournal,
  boundary,
  checkDatabase,
  collectJournal,
  hashSchema,
  lineage,
  matchJournal,
  projectList,
  readJournal,
  supportedStorage,
  withDatabase,
} from './storage.js'

const manifestSchema = z.strictObject({
  format: z.literal('memrova-server'),
  version: z.literal(1),
  source: z.uuid(),
  createdAt: z.iso.datetime(),
  databases: z
    .array(
      boundary.extend({
        schema: z.literal([databaseVersion, attachmentVersion]),
        sha256: hashSchema,
        bytes: z.int().positive().max(snapshotLimit),
      }),
    )
    .min(1),
})

function temporary<T>(action: (path: string) => T) {
  const path = mkdtempSync(join(tmpdir(), 'memrova-recovery-'))
  try {
    return action(path)
  } finally {
    rmSync(path, { force: true, recursive: true })
  }
}

function unpack(archive: string | Buffer, key: Uint8Array, home: string) {
  return temporary((scratch) => {
    const body = join(scratch, 'payload')
    if (typeof archive === 'string') unsealSnapshot(archive, key, body)
    else write(body, openSealed(archive, key))
    return withInput(body, (fd, size) => extract(fd, size, home))
  })
}

function extract(fd: number, size: number, home: string) {
  const parts = readPrefix(fd, Math.min(size, manifestLimit))
  const split = parts.indexOf(10)
  if (split < 0) throw new Error('Missing archive manifest')
  const manifest = manifestSchema.parse(JSON.parse(parts.subarray(0, split).toString('utf8')))
  if (
    manifest.databases[0].project !== null ||
    new Set(manifest.databases.map((item) => item.project)).size !== manifest.databases.length
  ) {
    throw new Error('Invalid archive database list')
  }
  mkdirSync(join(home, 'projects'), { mode: 0o700 })
  let offset = split + 1
  for (const { project, bytes, sha256, epoch, sequence, schema } of manifest.databases) {
    if (offset + bytes > size) throw new Error('Truncated database')
    extractDatabase(fd, offset, bytes, sha256, file(home, project ?? undefined))
    offset += bytes
    const checked = withDatabase(home, project, (db) => checkDatabase(db, project))
    if (checked.schema !== schema || checked.epoch !== epoch || checked.sequence !== sequence)
      throw new Error('Archive stream boundaries differ')
  }
  if (
    offset !== size ||
    JSON.stringify(projectList(home)) !==
      JSON.stringify(manifest.databases.slice(1).map((item) => item.project))
  ) {
    throw new Error('Archive project catalogue differs')
  }
  return manifest
}

export function createBackup(home: string, archive: string, key: Uint8Array, capturedAt?: Date) {
  separate(home, archive)
  const release = acquireWriter(home)
  try {
    return temporary((snapshot) => {
      const projects = supportedStorage(home)
      const source = lineage(home)
      mkdirSync(join(snapshot, 'projects'), { mode: 0o700 })
      const databases: z.infer<typeof manifestSchema>['databases'] = []
      const paths: string[] = []
      let total = 0
      for (const project of projects) {
        const path = file(snapshot, project ?? undefined)
        withDatabase(home, project, (db) => db.prepare('VACUUM INTO ?').run(path))
        chmodSync(path, 0o600)
        const boundary = withDatabase(snapshot, project, (db) => checkDatabase(db, project))
        const data = describeFile(path)
        total += data.bytes
        if (total > snapshotLimit) throw new Error('Storage exceeds the archive size limit')
        databases.push({
          ...boundary,
          ...data,
        })
        paths.push(path)
      }
      const manifest = manifestSchema.parse({
        format: 'memrova-server',
        version: 1,
        source,
        createdAt: (capturedAt ?? new Date()).toISOString(),
        databases,
      })
      publishFile(archive, (candidate) => {
        sealSnapshot(candidate, key, json(manifest), paths)
        verifyBackup(candidate, key)
      })
      return manifest
    })
  } finally {
    release()
  }
}

export function verifyBackup(archive: string | Buffer, key: Uint8Array) {
  return temporary((path) => unpack(archive, key, path))
}

export function createDeletionJournal(home: string, journal: string, key: Uint8Array) {
  separate(home, journal)
  const release = acquireWriter(home)
  try {
    const document = readJournal(collectJournal(home, lineage(home)))
    publish(journal, seal(json(document), key))
    return {
      source: document.source,
      createdAt: document.createdAt,
      streams: document.streams.length,
    }
  } finally {
    release()
  }
}

export function loadJournal(path: string, key: Uint8Array) {
  return readJournal(JSON.parse(openSealed(path, key).toString('utf8')))
}

export function restoreBackup(archive: string, target: string, key: Uint8Array, journalPath: string) {
  const journal = loadJournal(journalPath, key)
  return freshDirectory(target, () => {
    const manifest = unpack(archive, key, target)
    matchJournal(manifest.source, manifest.createdAt, manifest.databases, journal)
    migrate(
      target,
      journal.streams.flatMap((item) => (item.project === null ? [] : [item.project])),
    )
    withDatabase(
      target,
      null,
      (db) =>
        transaction(db, () => {
          db.exec(`DELETE FROM owner; DELETE FROM pairings; DELETE FROM login_tickets;
        UPDATE devices SET digest=NULL, revoked_at=coalesce(revoked_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`)
        }),
      false,
    )
    applyJournal(target, journal)
    lineage(target, manifest.source)
    return {
      source: manifest.source,
      createdAt: manifest.createdAt,
      databases: journal.streams.length,
      ownerSetupRequired: true,
    }
  })
}
