import { createHash } from 'node:crypto'
import { linkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { addAttachment, portableAttachments, restoreAttachments } from '../packages/backup/attachments.js'
import { acquireWriter } from '../packages/backup/lock.js'
import { withDatabase } from '../packages/backup/storage.js'
import { isAttachmentDatabase } from '../packages/database/attachments.js'
import { migrate, transaction } from '../packages/database/index.js'
import { deleteEntity, deletionJournal } from '../packages/sync/server.js'
import { applyOwner } from '../packages/sync/write.js'

const project = 'attachments'
const stream = 'project:' + project
const branch = 'main'
const content = 'Synthetic note about a folding desk.\nСтол складывается.\n'
const id = (name: string) => createHash('sha256').update(name).digest('hex')
const message = id('visible')
let folder: string
let home: string
let root: string
let path: string

function original(
  target: string,
  name: string,
  role = 'user',
  messageBranch = branch,
  text = 'Fixture source',
) {
  const entity_id = id(name)
  return withDatabase(
    target,
    project,
    (db) =>
      applyOwner(db, stream, {
        type: 'message.put',
        entity_id,
        op_id: entity_id,
        base_rev: null,
        payload: {
          id: entity_id,
          conversation_id: id(name + '-conversation'),
          native_key: id(name + '-key'),
          native_id: id(name + '-native'),
          source: 'test',
          profile: 'fixture',
          role,
          kind: 'text',
          seq: 1,
          occurred_at: '2026-01-01T00:00:00Z',
          redacted_text: text,
          origin_type: 'log',
          branch: messageBranch,
        },
      }),
    false,
  )
}

const options = () => ({ project, root, branch, message, path, consent: true })
const version = (target: string) =>
  withDatabase(target, project, (db) => db.prepare('PRAGMA user_version').get()!.user_version)

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'memrova-attachments-'))
  home = join(folder, 'home')
  root = join(folder, 'root')
  mkdirSync(root)
  path = join(root, 'original-name.txt')
  writeFileSync(path, content)
  migrate(home, [project])
  expect(original(home, 'visible').outcome).toBe('applied')
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

test('requires consent, a visible scoped source and a permitted bounded text file before enabling storage', () => {
  expect(original(home, 'closed', 'user', 'other').outcome).toBe('applied')
  expect(original(home, 'tool', 'tool').outcome).toBe('applied')
  expect(
    original(home, 'recursive', 'user', branch, '<memrova-context>invalid</memrova-context>').outcome,
  ).toBe('applied')
  expect(addAttachment.bind(null, home, { ...options(), consent: false })).toThrow(/consent/i)
  for (const invalid of ['missing', 'closed', 'tool', 'recursive'])
    expect(() => addAttachment(home, { ...options(), message: id(invalid) })).toThrow()
  const outside = join(folder, 'outside.txt')
  writeFileSync(outside, content)
  expect(() => addAttachment(home, { ...options(), path: outside })).toThrow()
  const hardLink = join(root, 'hard-link.txt')
  linkSync(outside, hardLink)
  expect(() => addAttachment(home, { ...options(), path: hardLink })).toThrow()
  const redirected = join(root, 'redirected')
  symlinkSync(folder, redirected, process.platform === 'win32' ? 'junction' : 'dir')
  expect(() => addAttachment(home, { ...options(), path: join(redirected, 'outside.txt') })).toThrow()
  expect(() => addAttachment(home, { ...options(), path: root })).toThrow()
  const unsupported = join(root, 'document.pdf')
  writeFileSync(unsupported, content)
  expect(() => addAttachment(home, { ...options(), path: unsupported })).toThrow()
  writeFileSync(join(root, '.memoryignore'), '*.txt\n')
  expect(() => addAttachment(home, options())).toThrow()
  rmSync(join(root, '.memoryignore'))
  for (const data of [
    Buffer.from([0xc3, 0x28]),
    Buffer.from([0]),
    Buffer.alloc(256 * 1024 + 1, 0x61),
    Buffer.from('password=fixture-secret-cannot-leak'),
  ]) {
    writeFileSync(path, data)
    expect(() => addAttachment(home, options())).toThrow()
  }
  const release = acquireWriter(home)
  try {
    expect(() => addAttachment(home, options())).toThrow()
  } finally {
    release()
  }
  expect(version(home)).toBe(4)
  expect(withDatabase(home, project, (db) => isAttachmentDatabase(db))).toBe(false)
})

test('writes one immutable content record, keeps it outside FTS, and cascades parent deletion into the journal', () => {
  const first = addAttachment(home, options())
  const duplicate = addAttachment(home, options())
  expect(first).toEqual({
    id: expect.any(String),
    sha256: id(content),
    bytes: Buffer.byteLength(content),
    added: true,
  })
  expect(duplicate).toEqual({ ...first, added: false })
  expect(version(home)).toBe(5)
  withDatabase(
    home,
    project,
    (db) => {
      expect(isAttachmentDatabase(db)).toBe(true)
      expect(portableAttachments(db, project)).toEqual([
        {
          id: first.id,
          messageId: message,
          revision: 1,
          branch,
          mime: 'text/plain',
          bytes: first.bytes,
          sha256: first.sha256,
          content,
        },
      ])
      expect(db.prepare('SELECT count(*) n FROM sync_revisions').get()!.n).toBe(1)
      expect(
        db.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'folding'").get(),
      ).toBeUndefined()
      expect(
        db.prepare("SELECT rowid FROM memory_fts WHERE memory_fts MATCH 'folding'").get(),
      ).toBeUndefined()
      expect(() => db.prepare('UPDATE attachments SET branch=? WHERE id=?').run('other', first.id)).toThrow(
        /immutable/,
      )
      expect(deleteEntity(db, stream, message).entity_ids).toContain(message)
      expect(deletionJournal(db, stream).ids).toEqual([message])
      expect(portableAttachments(db, project)).toEqual([])
      expect(db.prepare('SELECT id FROM attachments').all()).toEqual([])
    },
    false,
  )
  expect(() => addAttachment(home, options())).toThrow()
})

test('validates portable rows atomically and leaves schema 4 for an empty list', () => {
  addAttachment(home, options())
  const rows = withDatabase(home, project, (db) => portableAttachments(db, project))
  const destination = join(folder, 'destination')
  migrate(destination, [project])
  expect(original(destination, 'visible').outcome).toBe('applied')
  withDatabase(
    destination,
    project,
    (db) => {
      transaction(db, () => restoreAttachments(db, project, []))
      for (const invalid of [
        { ...rows[0], content: 'Changed' },
        { ...rows[0], content: content.replace('desk', 'disk') },
        { ...rows[0], id: id('forged') },
        { ...rows[0], branch: 'other' },
        { ...rows[0], revision: 99 },
        { ...rows[0], name: 'must not be accepted' },
      ]) {
        expect(() => transaction(db, () => restoreAttachments(db, project, [invalid]))).toThrow()
        expect(isAttachmentDatabase(db)).toBe(false)
      }
      expect(() => transaction(db, () => restoreAttachments(db, project, [...rows, ...rows]))).toThrow()
      expect(isAttachmentDatabase(db)).toBe(false)
      transaction(db, () => restoreAttachments(db, project, rows))
      expect(portableAttachments(db, project)).toEqual(rows)
    },
    false,
  )
})

test('keeps the original revision and refuses portable export once the current source leaves its scope', () => {
  addAttachment(home, options())
  withDatabase(
    home,
    project,
    (db) => {
      const update = (base_rev: number, patch: Record<string, unknown>) => {
        const { payload } = db
          .prepare('SELECT payload FROM messages WHERE stream=? AND id=?')
          .get(stream, message)!
        return applyOwner(db, stream, {
          type: 'message.put',
          entity_id: message,
          op_id: 'update-' + base_rev,
          base_rev,
          payload: { ...JSON.parse(String(payload)), ...patch },
        })
      }
      expect(update(1, { redacted_text: 'Later public text' }).revision).toBe(2)
      expect(portableAttachments(db, project)[0].revision).toBe(1)
      expect(update(2, { branch: 'other' }).revision).toBe(3)
      expect(() => portableAttachments(db, project)).toThrow(/scope/i)
      expect(db.prepare('SELECT revision FROM attachments').get()!.revision).toBe(1)
    },
    false,
  )
})

test(
  'refuses a conflicted source without discarding its prior attachment',
  () => {
    const first = addAttachment(home, options())
    withDatabase(
      home,
      project,
      (db) => {
        const { payload } = db
          .prepare('SELECT payload FROM messages WHERE stream=? AND id=?')
          .get(stream, message)!
        expect(
          applyOwner(db, stream, {
            type: 'message.put',
            entity_id: message,
            op_id: 'conflict',
            base_rev: null,
            payload: {
              ...JSON.parse(String(payload)),
              redacted_text: 'A different account of the same turn',
            },
          }).outcome,
        ).toBe('conflict')
        expect(() => portableAttachments(db, project)).toThrow(/conflicted/i)
        expect(db.prepare('SELECT id FROM attachments').get()!.id).toBe(first.id)
      },
      false,
    )
    expect(() => addAttachment(home, options())).toThrow(/conflicted/i)
  },
  process.platform === 'win32' ? 15_000 : 5_000,
)
