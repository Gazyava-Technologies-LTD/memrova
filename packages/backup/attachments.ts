import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { allowed, redact } from '../adapters/privacy.js'
import { historySchema, sameHistoryIdentity } from '../adapters/schema.js'
import {
  attachmentEntryCountLimit,
  attachmentEntryLimit,
  attachmentStreamLimit,
} from '../database/attachments.js'
import { attachmentVersion, enableAttachments, storageVersion, transaction } from '../database/index.js'
import { contextInput, isRecursive } from '../memory/schema.js'
import { digest } from './files.js'
import { acquireWriter } from './lock.js'
import { hashSchema, projectList, projectSchema, streamName, withDatabase } from './storage.js'

const branch = contextInput.shape.branch
export const portableAttachmentSchema = z.strictObject({
  id: hashSchema,
  messageId: hashSchema,
  revision: z.int().positive(),
  branch,
  mime: z.literal('text/plain'),
  bytes: z.int().min(1).max(attachmentEntryLimit),
  sha256: hashSchema,
  content: z.string().min(1).max(attachmentEntryLimit),
})
export type Attachment = z.infer<typeof portableAttachmentSchema>

const localInput = z.strictObject({
  project: projectSchema,
  root: z.string().min(1),
  branch,
  message: hashSchema,
  path: z.string().min(1),
  consent: z.boolean(),
})
type LocalInput = z.input<typeof localInput>

function parent(db: DatabaseSync, stream: string, message: string, scope: string, revision?: number) {
  const row = db
    .prepare(
      `SELECT h.revision current_revision, active.payload current_payload, original.payload original_payload
    FROM messages m
    JOIN sync_heads h ON h.stream=m.stream AND h.entity_id=m.id AND h.conflicted=0
    JOIN sync_revisions active ON active.stream=h.stream AND active.entity_id=h.entity_id
      AND active.revision=h.revision AND active.kind='message'
    JOIN sync_revisions original ON original.stream=h.stream AND original.entity_id=h.entity_id
      AND original.revision=coalesce(?,h.revision) AND original.kind='message' AND original.conflict_id IS NULL
    WHERE m.stream=? AND m.id=?
      AND NOT EXISTS (SELECT 1 FROM sync_tombstones t WHERE t.stream=m.stream AND t.entity_id=m.id)`,
    )
    .get(revision ?? null, stream, message)
  if (!row) throw new Error('Attachment source is missing, deleted or conflicted')
  const current = historySchema.parse(JSON.parse(String(row.current_payload)))
  const original = historySchema.parse(JSON.parse(String(row.original_payload)))
  if (
    current.branch !== scope ||
    original.branch !== scope ||
    current.id !== message ||
    !sameHistoryIdentity(current, original)
  )
    throw new Error('Attachment source does not match the requested scope')
  if (
    (current.role !== 'user' && current.role !== 'assistant') ||
    current.kind !== 'text' ||
    original.kind !== 'text' ||
    isRecursive(db, stream, current.redacted_text) ||
    isRecursive(db, stream, original.redacted_text)
  )
    throw new Error('Attachment source is not an eligible conversation message')
  return {
    revision: Number(row.current_revision),
    profile: current.profile,
    conversation: current.conversation_id,
  }
}

function textContent(bytes: Uint8Array) {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('Attachment content is not valid UTF-8')
  }
  if (!text.trim() || /[\p{Cc}\p{Cf}]/u.test(text.replace(/[\t\r\n]/gu, '')))
    throw new Error('Attachment content is not plain text')
  if (redact(text) !== text || /<memrova-(?:context|internal)\b/iu.test(text))
    throw new Error('Attachment content contains disallowed material')
  return text
}

function readLocal(options: LocalInput, profile: string, conversation: string) {
  const reject = () =>
    new Error('Attachment file is outside the approved scope or is not a permitted .txt file')
  const path = resolve(options.path)
  const root = resolve(options.root)
  const policy = { root, project: options.project, profile }
  const rel = relative(root, path)
  if (
    !rel ||
    isAbsolute(rel) ||
    rel === '..' ||
    rel.startsWith('..' + sep) ||
    extname(path).toLowerCase() !== '.txt'
  )
    throw reject()

  const checkPath = () => {
    if (relative(realpathSync(root), root) || relative(realpathSync(path), path)) throw reject()
    for (let directory = dirname(path); relative(root, directory); directory = dirname(directory)) {
      if (!lstatSync(directory).isDirectory()) throw reject()
    }
    if (!lstatSync(root).isDirectory() || !allowed(policy, path, conversation, true)) throw reject()
    const st = lstatSync(path)
    if (!st.isFile() || st.nlink !== 1 || st.size < 1 || st.size > attachmentEntryLimit) throw reject()
    return st
  }

  try {
    const expected = checkPath()
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const unchanged = (st: typeof expected) =>
        st.isFile() &&
        st.dev === expected.dev &&
        st.ino === expected.ino &&
        st.nlink === 1 &&
        st.size === expected.size &&
        st.mtimeMs === expected.mtimeMs &&
        st.ctimeMs === expected.ctimeMs
      if (!unchanged(fstatSync(fd))) throw reject()
      const data = Buffer.alloc(expected.size)
      let offset = 0
      while (offset < data.length) {
        const n = readSync(fd, data, offset, data.length - offset, offset)
        if (!n) throw reject()
        offset += n
      }
      if (!unchanged(fstatSync(fd)) || !unchanged(checkPath())) throw reject()
      return data
    } finally {
      closeSync(fd)
    }
  } catch {
    throw reject()
  }
}

function attachmentId(project: string, message: string, revision: number, checksum: string) {
  return digest(Buffer.from(JSON.stringify([project, message, revision, checksum])))
}

function versioned(db: DatabaseSync, project: string) {
  projectSchema.parse(project)
  if (storageVersion(db, true) !== attachmentVersion) return false
  if (db.prepare('SELECT 1 FROM attachments WHERE stream<>? LIMIT 1').get(streamName(project)))
    throw new Error('Attachment storage contains data from another project')
  return true
}

export function hasAttachments(db: DatabaseSync, project: string) {
  return versioned(db, project) && !!db.prepare('SELECT 1 FROM attachments LIMIT 1').get()
}

function storageUse(db: DatabaseSync, stream: string) {
  const row = db
    .prepare('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM attachments WHERE stream=?')
    .get(stream)!
  return { count: Number(row.n), bytes: Number(row.bytes) }
}

function checkLimits(count: number, bytes: number) {
  if (count > attachmentEntryCountLimit || bytes > attachmentStreamLimit)
    throw new Error('Project attachments exceed the size or count limit')
}

function insert(db: DatabaseSync, stream: string, item: Attachment, bytes: Uint8Array) {
  db.prepare(
    'INSERT INTO attachments(stream,id,message_id,revision,branch,mime,bytes,sha256,content) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(
    stream,
    item.id,
    item.messageId,
    item.revision,
    item.branch,
    item.mime,
    item.bytes,
    item.sha256,
    bytes,
  )
}

export function addAttachment(home: string, input: LocalInput) {
  const options = localInput.parse(input)
  if (!options.consent) throw new Error('Explicit attachment consent is required')
  if (
    process.platform === 'win32' &&
    [home, options.root, options.path].some((value) => {
      const path = resolve(value)
      return path.startsWith('\\\\') || path.slice(2).includes(':')
    })
  )
    throw new Error('Choose local files without Windows stream names')
  if (!lstatSync(home, { throwIfNoEntry: false })?.isDirectory())
    throw new Error('Choose an existing local storage directory')
  const stream = streamName(options.project)
  const release = acquireWriter(home)
  try {
    if (!projectList(home).includes(options.project)) throw new Error('Attachment project is not catalogued')
    return withDatabase(
      home,
      options.project,
      (db) => {
        versioned(db, options.project)
        const source = parent(db, stream, options.message, options.branch)
        const data = readLocal(options, source.profile, source.conversation)
        const checksum = digest(data)
        const item: Attachment = {
          id: attachmentId(options.project, options.message, source.revision, checksum),
          messageId: options.message,
          revision: source.revision,
          branch: options.branch,
          mime: 'text/plain',
          bytes: data.length,
          sha256: checksum,
          content: textContent(data),
        }
        if (isRecursive(db, stream, item.content))
          throw new Error('Attachment content contains disallowed material')
        return transaction(db, () => {
          if (parent(db, stream, options.message, options.branch).revision !== item.revision)
            throw new Error('Attachment source changed during collection')
          enableAttachments(db)
          const existing = db
            .prepare('SELECT content FROM attachments WHERE stream=? AND id=?')
            .get(stream, item.id)?.content
          if (existing instanceof Uint8Array) {
            if (!Buffer.from(existing).equals(data)) throw new Error('Stored attachment content differs')
          } else {
            const used = storageUse(db, stream)
            checkLimits(used.count + 1, used.bytes + data.length)
            insert(db, stream, item, data)
          }
          return { id: item.id, sha256: checksum, bytes: data.length, added: existing === undefined }
        })
      },
      false,
    )
  } finally {
    release()
  }
}

function verified(project: string, item: Attachment, bytes: Uint8Array) {
  if (
    bytes.length !== item.bytes ||
    digest(bytes) !== item.sha256 ||
    item.id !== attachmentId(project, item.messageId, item.revision, item.sha256) ||
    textContent(bytes) !== item.content
  )
    throw new Error('Attachment identity, size or content checksum differs')
  return item
}

export function portableAttachments(db: DatabaseSync, project: string): Attachment[] {
  if (!hasAttachments(db, project)) return []
  const stream = streamName(project)
  const { count, bytes } = storageUse(db, stream)
  checkLimits(count, bytes)
  return db
    .prepare(
      'SELECT id,message_id,revision,branch,mime,bytes,sha256,content FROM attachments WHERE stream=? ORDER BY id',
    )
    .all(stream)
    .map((row) => {
      if (!(row.content instanceof Uint8Array)) throw new Error('Invalid attachment payload')
      const item = portableAttachmentSchema.parse({
        id: row.id,
        messageId: row.message_id,
        revision: row.revision,
        branch: row.branch,
        mime: row.mime,
        bytes: row.bytes,
        sha256: row.sha256,
        content: textContent(row.content),
      })
      parent(db, stream, item.messageId, item.branch, item.revision)
      return verified(project, item, row.content)
    })
}

export function restoreAttachments(db: DatabaseSync, project: string, rows: unknown[]): void {
  const enabled = versioned(db, project)
  if (!rows.length) return
  if (!db.isTransaction) throw new Error('Attachment restore requires an active transaction')
  const stream = streamName(project)
  const used = enabled ? storageUse(db, stream) : { count: 0, bytes: 0 }
  checkLimits(used.count + rows.length, used.bytes)
  const ids = new Set<string>()
  const validated = rows.map((row) => {
    const item = portableAttachmentSchema.parse(row)
    used.bytes += item.bytes
    checkLimits(used.count + rows.length, used.bytes)
    if (ids.has(item.id)) throw new Error('Duplicate portable attachment')
    ids.add(item.id)
    const bytes = Buffer.from(item.content, 'utf8')
    if (bytes.toString('utf8') !== item.content) throw new Error('Invalid UTF-8 attachment content')
    verified(project, item, bytes)
    parent(db, stream, item.messageId, item.branch, item.revision)
    return { item, bytes }
  })
  enableAttachments(db)
  for (const { item, bytes } of validated) insert(db, stream, item, bytes)
}
