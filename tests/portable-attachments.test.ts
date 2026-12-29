import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { addAttachment, portableAttachments } from '../packages/backup/attachments.js'
import { maximumBytes } from '../packages/backup/files.js'
import { createDeletionJournal } from '../packages/backup/server.js'
import { exportData, importData } from '../packages/backup/portable.js'
import { connect, file, migrate } from '../packages/database/index.js'
import { applyOwner, deleteEntity } from '../packages/sync/index.js'

const temp: string[] = []
const project = 'sample'
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const privateMarker = 'synthetic-server-verifier-marker'

afterEach(() => {
  for (const root of temp.splice(0)) rmSync(root, { force: true, recursive: true })
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-portable-test-')))
  temp.push(root)
  const home = join(root, 'server')
  const bundle = join(root, 'bundle')
  const target = join(root, 'destination')
  const path = join(root, 'journal')
  const key = randomBytes(32)
  migrate(home, [project, 'unchanged'])
  using global = connect(file(home), false).db
  global
    .prepare('INSERT INTO owner VALUES(1,?,?)')
    .run(Buffer.from(privateMarker), Buffer.from(privateMarker))
  using db = connect(file(home, project), false).db
  const message = (name: string) => ({
    id: hash(name),
    conversation_id: hash('conversation'),
    native_key: hash(name + 'key'),
    native_id: hash(name + 'native'),
    source: 'codex',
    profile: 'demo',
    branch: 'main',
    seq: 1,
    role: 'user',
    kind: 'text',
    occurred_at: '2026-01-02T03:04:05.000Z',
    redacted_text: name,
    origin_type: 'log',
  })
  const messageIds = ['retained', 'removed'].map((name) => {
    const payload = message(name)
    expect(
      applyOwner(db, 'project:' + project, {
        type: 'message.put',
        op_id: name,
        entity_id: payload.id,
        base_rev: null,
        payload,
      }).outcome,
    ).toBe('applied')
    return payload.id
  })
  return { root, home, bundle, target, trusted: { path, key }, messageIds }
}

function attach(f: ReturnType<typeof fixture>, index: number, content: string) {
  const path = join(f.root, `document-${index}.txt`)
  writeFileSync(path, content)
  return addAttachment(f.home, {
    project,
    root: f.root,
    branch: 'main',
    message: f.messageIds[index]!,
    path,
    consent: true,
  })
}

it('keeps the original bundle format when no project has attachments', () => {
  const { home, bundle, target, trusted } = fixture()
  const manifest = exportData(home, bundle, true)
  expect(manifest.version).toBe(1)
  expect(manifest.streams.every((stream) => !('attachments' in stream))).toBe(true)
  expect(existsSync(join(bundle, 'projects', project, 'attachments.jsonl'))).toBe(false)
  createDeletionJournal(home, trusted.path, trusted.key)
  expect(importData(bundle, target, trusted)).toEqual({ imported: true, databases: 3 })
})

it('requires explicit consent before reading attachment records from a v2 bundle', () => {
  const { home, bundle, target, trusted } = fixture()
  const previous = exportData(home, bundle)
  const records = '{"synthetic":"attachment"}\n'
  const streams = previous.streams.map((stream) =>
    stream.project === project ? { ...stream, attachments: { sha256: hash(records), records: 1 } } : stream,
  )
  writeFileSync(join(bundle, 'projects', project, 'attachments.jsonl'), records)
  writeFileSync(join(bundle, 'manifest.json'), JSON.stringify({ ...previous, version: 2, streams }) + '\n')
  createDeletionJournal(home, trusted.path, trusted.key)
  expect(() => importData(bundle, target, trusted)).toThrow('--include-attachments')
  expect(existsSync(target)).toBe(false)

  const global = { ...streams[0], attachments: { sha256: hash(records), records: 1 } }
  writeFileSync(
    join(bundle, 'manifest.json'),
    JSON.stringify({ ...previous, version: 2, streams: [global, ...streams.slice(1)] }) + '\n',
  )
  expect(() => importData(bundle, target, trusted, true)).toThrow('require a project stream')
  expect(existsSync(target)).toBe(false)

  writeFileSync(join(bundle, 'manifest.json'), JSON.stringify({ ...previous, version: 2 }) + '\n')
  expect(() => importData(bundle, target, trusted, true)).toThrow('require a project stream')
})

it('round-trips approved project text with explicit consent and applies later message deletions', () => {
  const f = fixture()
  const { root, home, bundle, target, trusted, messageIds } = f
  const retained = 'First line\nSecond line with café and a "quote".\n'
  const removed = 'Deleted attachment text canary'
  const approval = attach(f, 0, retained)
  attach(f, 1, removed)
  const refused = join(root, 'refused')
  expect(() => exportData(home, refused)).toThrow('--include-attachments')
  expect(existsSync(refused)).toBe(false)

  const manifest = exportData(home, bundle, true)
  expect(manifest.version).toBe(2)
  const fileName = join(bundle, 'projects', project, 'attachments.jsonl')
  const data = readFileSync(fileName)
  expect(manifest.streams.find((stream) => stream.project === project)).toMatchObject({
    attachments: { sha256: hash(data), records: 2 },
  })
  expect(data.toString('utf8')).not.toContain(privateMarker)
  expect(readFileSync(join(bundle, 'global', 'events.jsonl'), 'utf8')).not.toContain(privateMarker)
  expect(existsSync(join(bundle, 'global', 'attachments.jsonl'))).toBe(false)
  expect(existsSync(join(bundle, 'projects', 'unchanged', 'attachments.jsonl'))).toBe(false)

  const source = connect(file(home, project), false).db
  try {
    expect(deleteEntity(source, 'project:' + project, messageIds[1]!).entity_ids).toEqual([messageIds[1]])
  } finally {
    source.close()
  }
  createDeletionJournal(home, trusted.path, trusted.key)
  expect(() => importData(bundle, target, trusted)).toThrow('--include-attachments')
  expect(importData(bundle, target, trusted, true)).toEqual({ imported: true, databases: 3 })
  expect(importData(bundle, target, trusted, true)).toEqual({ imported: false, databases: 3 })
  for (const [id, version] of [
    [undefined, 4],
    ['unchanged', 4],
    [project, 5],
  ] as const) {
    using db = connect(file(target, id), false, true).db
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(version)
    if (id === undefined) expect(db.prepare('SELECT * FROM owner').all()).toEqual([])
    if (id === project) {
      expect(portableAttachments(db, project)).toEqual([
        {
          id: approval.id,
          messageId: messageIds[0],
          revision: 1,
          branch: 'main',
          mime: 'text/plain',
          bytes: approval.bytes,
          sha256: approval.sha256,
          content: retained,
        },
      ])
    }
  }
  expect(readFileSync(file(target, project)).includes(Buffer.from(removed))).toBe(false)

  using sourceAfterTransfer = connect(file(home, project), false).db
  expect(deleteEntity(sourceAfterTransfer, 'project:' + project, messageIds[0]!).entity_ids).toEqual([
    messageIds[0],
  ])
  expect(sourceAfterTransfer.prepare('PRAGMA user_version').get()?.user_version).toBe(5)
  expect(exportData(home, join(root, 'empty-project-bundle')).version).toBe(1)
})

it('rejects altered, over-budget and unbound portable attachments without leaving a destination', () => {
  const f = fixture()
  const { home, bundle, target, trusted } = f
  attach(f, 0, 'Synthetic archive content.\n')
  const manifest = exportData(home, bundle, true)
  const path = join(bundle, 'projects', project, 'attachments.jsonl')
  const original = readFileSync(path, 'utf8')
  createDeletionJournal(home, trusted.path, trusted.key)

  const importBundle = () => importData(bundle, target, trusted, true)
  writeFileSync(path, original.replace('archive', 'altered'))
  expect(importBundle).toThrow('attachment checksum mismatch')
  expect(existsSync(target)).toBe(false)

  // The attachment file alone fits, but the manifest and event files share its budget.
  truncateSync(path, maximumBytes)
  expect(importBundle).toThrow('oversized file')
  expect(existsSync(target)).toBe(false)

  const rewrite = (records: string, count = 1) => {
    writeFileSync(path, records)
    const streams = manifest.streams.map((stream) =>
      stream.project === project
        ? { ...stream, attachments: { sha256: hash(records), records: count } }
        : stream,
    )
    writeFileSync(join(bundle, 'manifest.json'), JSON.stringify({ ...manifest, streams }) + '\n')
  }
  rewrite(original, 2)
  expect(importBundle).toThrow('attachment count differs')
  expect(existsSync(target)).toBe(false)

  rewrite(JSON.stringify({ ...JSON.parse(original), unknown: true }) + '\n')
  expect(importBundle).toThrow('Invalid portable attachment record')
  expect(existsSync(target)).toBe(false)

  rewrite(original.repeat(2), 2)
  expect(importBundle).toThrow('Duplicate portable attachment')
  expect(existsSync(target)).toBe(false)

  // Recompute the manifest checksum to exercise record-level verification.
  rewrite(original.replace('archive', 'altered'))
  expect(importBundle).toThrow('content checksum differs')
  expect(existsSync(target)).toBe(false)

  const parsed = JSON.parse(original)
  const messageId = hash('unrelated message')
  const id = hash(JSON.stringify([project, messageId, parsed.revision, parsed.sha256]))
  rewrite(JSON.stringify({ ...parsed, id, messageId }) + '\n')
  expect(importBundle).toThrow('source is missing')
  expect(existsSync(target)).toBe(false)
})
