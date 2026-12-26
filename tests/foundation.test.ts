import { it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readdirSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, file, migrate, status } from '../packages/database/index.js'
import { searchMessages } from '../packages/database/messages.js'

const home = () => {
  const path = mkdtempSync(join(tmpdir(), 'memrova-'))
  paths.push(path)
  return path
}
const paths: string[] = []
afterEach(() => {
  for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true })
})
it('persists indexed messages in one project across repeat migration', () => {
  const path = home()
  expect(status(path)).toEqual({ initialized: false })
  migrate(path, ['a', 'b'])
  const { db } = connect(file(path, 'a'), false)
  db.prepare('INSERT INTO messages(stream,id,conversation_id,seq,redacted_text) VALUES(?,?,?,?,?)').run(
    'project:a',
    '1',
    'chat',
    2,
    'Проверка JSONL',
  )
  expect(searchMessages(db, 'проверка', 10, 'project:a')).toHaveLength(1)
  db.close()
  migrate(path, ['a', 'b'])
  expect(status(path)).toMatchObject({
    fts5: true,
    databases: [
      { id: null, messages: 0 },
      { id: 'a', messages: 1 },
      { id: 'b', messages: 0 },
    ],
  })
  for (const id of ['a', 'b', undefined]) {
    const { db } = connect(file(path, id))
    expect(searchMessages(db, 'jsonl', 20, 'project:a')).toHaveLength(id === 'a' ? 1 : 0)
    expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1)
    db.close()
  }
})
it('loads vec0 on supported CI builds and supports nearest neighbor search', () => {
  const { db, vectorVersion } = connect(':memory:')
  expect(vectorVersion).toBe('v0.1.9')
  db.exec("CREATE VIRTUAL TABLE v USING vec0(a float[2]); INSERT INTO v(a) VALUES('[1,0]'),('[1,1]')")
  expect(db.prepare("SELECT distance FROM v WHERE a MATCH '[1,0]' AND k=1").get()?.distance).toBe(0)
  db.close()
})
it('rejects path traversal and future schemas, snapshots before migration', () => {
  const path = home()
  expect(() => migrate(path, ['../escape'])).toThrow()
  const { db } = connect(file(path))
  db.exec('CREATE TABLE previous(data TEXT); INSERT INTO previous VALUES(123)')
  db.close()
  migrate(path)
  const backups = join(path, 'backups')
  const copy = connect(join(backups, readdirSync(backups)[0]), false, true).db
  expect(copy.prepare('SELECT data FROM previous').get()?.data).toBe('123')
  copy.close()
  const newer = connect(file(path)).db
  newer.exec('PRAGMA user_version=999')
  newer.close()
  expect(() => migrate(path)).toThrow('Newer schema')
})
it('reports archive size independently of a missing derived FTS row', () => {
  const path = home()
  migrate(path)
  const { db } = connect(file(path))
  try {
    db.exec(
      "INSERT INTO messages(id,conversation_id,seq,redacted_text) VALUES('m','c',1,'synthetic'); DELETE FROM messages_fts",
    )
  } finally {
    db.close()
  }
  expect(status(path)).toMatchObject({ databases: [{ messages: 1 }] })
})
