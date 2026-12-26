import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  createBackup,
  createDeletionJournal,
  exportData,
  importData,
  restoreBackup,
  verifyBackup,
} from '../packages/backup/index.js'
import { createServer } from '../apps/server/index.js'
import { connect, file, migrate } from '../packages/database/index.js'
import { searchMessages } from '../packages/database/messages.js'
import { applyOwner, deleteEntity, pull } from '../packages/sync/index.js'

const roots: string[] = []
const time = '2026-01-02T03:04:05.000Z'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const secret = 'synthetic-credential-marker'

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memrova-backup-test-'))
  roots.push(root)
  const home = join(root, 'server')
  migrate(home, ['project'])
  const global = connect(file(home), false).db
  try {
    global.prepare('INSERT INTO owner VALUES(1,?,?)').run(Buffer.from(secret), Buffer.from(secret))
    global.prepare('INSERT INTO devices VALUES(?,?,?,?,?,NULL)').run('one', 'Device', secret, '1', time)
    global.prepare('INSERT INTO pairings(id,digest,expires) VALUES(?,?,?)').run('pairing', secret, 100)
    global.prepare('INSERT INTO login_tickets VALUES(?,?)').run(secret, 100)
  } finally {
    global.close()
  }
  const message = (name: string, text: string) => ({
    id: hash(name),
    conversation_id: hash('conversation'),
    native_key: hash(name + 'key'),
    native_id: hash(name + 'native'),
    source: 'codex',
    profile: 'demo',
    seq: 1,
    role: 'user',
    kind: 'text',
    occurred_at: time,
    redacted_text: text,
    origin_type: 'log',
  })
  const removed = message('removed', 'albatross marker to purge')
  const retained = message('retained', 'synthetic retained content')
  const project = connect(file(home, 'project'), false).db
  const stream = 'project:project'
  try {
    for (const [index, item] of [removed, retained].entries()) {
      expect(
        applyOwner(project, stream, {
          type: 'message.put',
          op_id: 'm' + index,
          entity_id: item.id,
          base_rev: null,
          payload: item,
        }).outcome,
      ).toBe('applied')
    }
    const memory = {
      kind: 'decision',
      body: 'retained relationship',
      status: 'user_stated',
      evidence: [{ message_id: retained.id }],
    }
    expect(
      applyOwner(project, stream, {
        type: 'memory.create',
        op_id: 'd1',
        entity_id: 'decision',
        base_rev: null,
        payload: memory,
      }).outcome,
    ).toBe('applied')
    expect(
      applyOwner(project, stream, {
        type: 'memory.update',
        op_id: 'd2',
        entity_id: 'decision',
        base_rev: 1,
        payload: {
          ...memory,
          body: 'changed relationship',
          edges: [{ relation: 'uses', target: retained.id, evidence: retained.id }],
        },
      }).revision,
    ).toBe(2)
    expect(
      applyOwner(project, stream, {
        type: 'memory.create',
        op_id: 'd3',
        entity_id: 'dependent',
        base_rev: null,
        payload: {
          ...memory,
          body: 'albatross quoted derivative',
          evidence: [{ message_id: removed.id }],
        },
      }).outcome,
    ).toBe('applied')
  } finally {
    project.close()
  }
  function remove() {
    const db = connect(file(home, 'project'), false).db
    try {
      return deleteEntity(db, stream, removed.id)
    } finally {
      db.close()
    }
  }
  return {
    root,
    home,
    stream,
    key: randomBytes(32),
    removed,
    retained,
    remove,
  }
}

it('verifies a physical archive, rejects tampering and stale journal, and stages a purged restore', () => {
  const { root, home, stream, key, removed, retained, remove } = fixture()
  const archive = join(root, 'snapshot'),
    journal = join(root, 'journal'),
    stale = join(root, 'stale'),
    target = join(root, 'restored')
  createDeletionJournal(home, stale, key)
  const manifest = createBackup(home, archive, key)
  expect(manifest.databases).toHaveLength(2)
  expect(readFileSync(archive).includes(Buffer.from('albatross'))).toBe(false)
  expect(verifyBackup(archive, key)).toEqual(manifest)
  expect(() => verifyBackup(archive, randomBytes(32))).toThrow('authentication failed')
  const broken = join(root, 'broken'),
    data = readFileSync(archive)
  data[data.length - 1] ^= 1
  writeFileSync(broken, data)
  expect(() => verifyBackup(broken, key)).toThrow('authentication failed')
  expect(remove().entity_ids).toEqual(['dependent', removed.id])
  createDeletionJournal(home, journal, key)
  expect(() => restoreBackup(archive, target, key, stale)).toThrow()
  expect(existsSync(target)).toBe(false)
  expect(restoreBackup(archive, target, key, journal)).toMatchObject({
    databases: 2,
    ownerSetupRequired: true,
  })
  expect(() => restoreBackup(archive, target, key, journal)).toThrow()
  const project = connect(file(target, 'project'), false).db
  const global = connect(file(target), false).db
  try {
    expect(searchMessages(project, 'albatross', 20, stream)).toEqual([])
    expect(searchMessages(project, 'retained', 20, stream)).toMatchObject([{ id: retained.id }])
    expect(
      project
        .prepare('SELECT revision FROM sync_revisions WHERE entity_id=? ORDER BY revision')
        .all('decision'),
    ).toEqual([{ revision: 1 }, { revision: 2 }])
    expect(project.prepare('SELECT 1 FROM sync_revisions WHERE entity_id=?').get('dependent')).toBeUndefined()
    const { epoch, events } = pull(project, { stream })
    expect(epoch).not.toBe(manifest.databases[1].epoch)
    expect(events.map((event) => event.entity_id)).toEqual(['dependent', removed.id])
    expect(global.prepare('SELECT * FROM owner').all()).toEqual([])
    expect(global.prepare('SELECT * FROM pairings').all()).toEqual([])
    expect(global.prepare('SELECT * FROM login_tickets').all()).toEqual([])
    expect(global.prepare('SELECT digest,revoked_at FROM devices').get()).toMatchObject({
      digest: null,
      revoked_at: expect.any(String),
    })
  } finally {
    project.close()
    global.close()
  }
  expect(readFileSync(file(target, 'project')).includes(Buffer.from('albatross'))).toBe(false)
  expect(readFileSync(file(target)).includes(Buffer.from(secret))).toBe(false)
})

it('preserves portable revisions and relationships without credentials and enforces the latest supplied deletions', () => {
  const { root, home, stream, key, retained, remove } = fixture()
  const bundle = join(root, 'bundle'),
    target = join(root, 'imported'),
    journal = join(root, 'journal')
  exportData(home, bundle)
  remove()
  createDeletionJournal(home, journal, key)
  expect(() => importData(bundle, target)).toThrow('journal is required')
  expect(existsSync(target)).toBe(false)
  const files = ['manifest.json', 'global/events.jsonl', 'projects/project/events.jsonl']
  for (const file of files) expect(readFileSync(join(bundle, file), 'utf8')).not.toContain(secret)
  expect(importData(bundle, target, { path: journal, key })).toEqual({
    imported: true,
    databases: 2,
  })
  expect(importData(bundle, target, { path: journal, key })).toEqual({
    imported: false,
    databases: 2,
  })
  const project = connect(file(target, 'project'), false).db
  try {
    expect(searchMessages(project, 'albatross', 20, stream)).toEqual([])
    expect(searchMessages(project, 'retained', 20, stream)).toMatchObject([{ id: retained.id }])
    expect(project.prepare('SELECT entity_id FROM sync_sources WHERE source_id=?').all(retained.id)).toEqual([
      { entity_id: 'decision' },
    ])
    expect(
      project
        .prepare('SELECT revision FROM sync_revisions WHERE entity_id=? ORDER BY revision')
        .all('decision'),
    ).toEqual([{ revision: 1 }, { revision: 2 }])
  } finally {
    project.close()
  }
  writeFileSync(join(bundle, files[2]), '{}\n')
  expect(() => importData(bundle, join(root, 'unsafe'), { path: journal, key })).toThrow('checksum mismatch')
})

it('blocks backup, journal and export while the normal server owns the writer lock', async () => {
  const { root, home, key } = fixture()
  const app = createServer({ home })
  try {
    expect(() => createBackup(home, join(root, 'snapshot'), key)).toThrow('Storage is in use')
    expect(() => createDeletionJournal(home, join(root, 'journal'), key)).toThrow('Storage is in use')
    expect(() => exportData(home, join(root, 'bundle'))).toThrow('Storage is in use')
  } finally {
    await app.close()
  }
  expect(createBackup(home, join(root, 'snapshot'), key).databases).toHaveLength(2)
})

it('refuses to roll back, relocate inside storage or overwrite an unrelated live journal', async () => {
  const { root, home, key, remove } = fixture()
  const path = join(root, 'external.mrv')
  const journal = { path, key }
  expect(() => createServer({ home, journal: { path: join(home, 'mirror.mrv'), key } })).toThrow('outside')
  await createServer({ home, journal }).close()
  remove()
  await createServer({ home, journal }).close()
  const bytes = readFileSync(path)
  expect(() => createServer({ home, journal: { path, key: randomBytes(32) } })).toThrow(
    'authentication failed',
  )
  const other = fixture()
  expect(() => createServer({ home: other.home, journal })).toThrow('different storage')
  expect(readFileSync(path)).toEqual(bytes)
  await createServer({ home, journal }).close()
})
