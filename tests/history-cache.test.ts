import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Socket } from 'node:net'
import { importLegacy, scanLog, type HistoryMessage, type LogOptions } from '../packages/adapters/index.js'
import { enqueueMessage, initializeCache } from '../packages/sync/index.js'
import { searchMessages } from '../packages/database/messages.js'

let root: string, db: DatabaseSync, log: LogOptions
const stream = 'project:example'
const accept = (m: HistoryMessage) => enqueueMessage(db, stream, m)
const input = (uuid: string, content: string) =>
  JSON.stringify({
    type: 'user',
    sessionId: 'fixture',
    uuid,
    cwd: root,
    message: { content },
    timestamp: '2026-01-01T10:00:00Z',
  }) + '\n'

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'memrova-cache-'))
  db = new DatabaseSync(join(root, 'cache.db'))
  initializeCache(db)
  log = {
    source: 'claude-code',
    profile: 'fixture',
    project: 'example',
    path: join(root, 'log.jsonl'),
    root,
    importExisting: true,
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it('allows no network activity for local collection and keeps secrets out of FTS and outbox', () => {
  const canary = 'SYNTHETICCANARY'
  const network = vi.spyOn(Socket.prototype, 'connect').mockImplementation(() => {
    throw Error('Network attempt')
  })
  const http = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Network attempt'))
  writeFileSync(log.path, input('public', 'Искать: экспорт\napi_key=' + canary))
  expect(scanLog(db, log, accept)).toMatchObject({ added: 1 })
  appendFileSync(log.path, input('private', canary))
  expect(scanLog(db, { ...log, privateMode: true }, accept)).toMatchObject({ excluded: 1 })
  expect(scanLog(db, { ...log, rescan: true }, accept)).toMatchObject({ known: 1, excluded: 1 })
  expect(searchMessages(db, 'экспорт', 5, stream)).toHaveLength(1)
  expect(searchMessages(db, canary, 5, stream)).toHaveLength(0)
  expect(searchMessages(db, 'экспорт', 5, 'project:other')).toHaveLength(0)
  const outbox = db.prepare('SELECT * FROM outbox').all()
  expect(outbox).toHaveLength(1)
  expect(JSON.stringify(outbox)).not.toContain(canary)
  expect(JSON.stringify(outbox)).not.toContain(root)
  expect(network).not.toHaveBeenCalled()
  expect(http).not.toHaveBeenCalled()
})

it('survives a real cache insertion failure, retries on restart and respects a deletion barrier', () => {
  writeFileSync(log.path, input('a', 'checkpoint'))
  db.exec("CREATE TRIGGER blocked BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'failure'); END")
  expect(() => scanLog(db, log, accept)).toThrow('failure')
  expect(db.prepare('SELECT 1 FROM outbox').all()).toHaveLength(0)
  db.exec('DROP TRIGGER blocked')
  db.close()
  db = new DatabaseSync(join(root, 'cache.db'))
  initializeCache(db)
  expect(scanLog(db, log, accept)).toMatchObject({ added: 1 })
  expect(searchMessages(db, 'checkpoint', 5, stream)).toHaveLength(1)
  expect(db.prepare('SELECT 1 FROM outbox').all()).toHaveLength(1)
  db.exec(`
    INSERT INTO sync_tombstones SELECT stream,id,1,'2026-01-01T10:00:00Z' FROM messages;
    DELETE FROM messages;
    DELETE FROM outbox;
  `)
  writeFileSync(log.path, input('a', 'corrected checkpoint'))
  expect(scanLog(db, { ...log, rescan: true }, accept)).toMatchObject({ excluded: 1 })
  expect(searchMessages(db, 'checkpoint', 5, stream)).toHaveLength(0)
  expect(db.prepare('SELECT 1 FROM outbox').all()).toHaveLength(0)
})

it('rejects unknown schemas and missing consent before importing a synthetic legacy database', async () => {
  const source = new DatabaseSync(log.path)
  source.exec('CREATE TABLE dialogs(id INTEGER PRIMARY KEY)')
  source.close()
  await expect(importLegacy(db, log, accept)).rejects.toThrow('Unsupported legacy schema')
  expect(db.prepare('SELECT 1 FROM outbox').all()).toHaveLength(0)
})

it('does not skip malformed message boundaries or expose payloads in diagnostics', () => {
  const malformed = JSON.parse(input('a', 'SYNTHETICCANARY'))
  malformed.message.role = 'new-role'
  malformed.type = 'assistant'
  writeFileSync(log.path, JSON.stringify(malformed) + '\n' + input('b', 'after'))
  const result = scanLog(db, log, accept)
  expect(result).toMatchObject({ added: 0, stopped: 'unknown_format' })
  expect(JSON.stringify(result)).not.toContain('SYNTHETICCANARY')
  expect(db.prepare('SELECT 1 FROM outbox').all()).toHaveLength(0)
})
