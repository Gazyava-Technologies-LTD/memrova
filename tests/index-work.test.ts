import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { syncSchema } from '../packages/sync/schema.js'
import { ensureMemoryTables, memoryTables } from '../packages/search/schema.js'
import { indexPending, searchMemories } from '../packages/search/index.js'

it('rolls back interrupted memory setup and repairs a partial legacy cache', () => {
  using db = new DatabaseSync(':memory:')
  db.exec(syncSchema)
  // Fail after creating the main table, before all its triggers exist.
  db.exec('CREATE INDEX memory_vectors ON sync_heads(revision)')
  expect(() => ensureMemoryTables(db)).toThrow()
  expect(db.isTransaction).toBe(false)
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='memory_index'").get()).toBeUndefined()
  db.exec('DROP INDEX memory_vectors')
  db.exec(memoryTables.slice(0, memoryTables.indexOf('CREATE VIRTUAL TABLE')))
  db.exec('BEGIN')
  ensureMemoryTables(db)
  expect(db.isTransaction).toBe(true)
  expect(db.prepare('SELECT count(*) n FROM context_fingerprints').get()?.n).toBe(0)
  db.exec('ROLLBACK')
  ensureMemoryTables(db)
  expect(db.prepare('SELECT count(*) n FROM memory_fts').get()?.n).toBe(0)
})

// Count payload accesses instead of timing a particular filesystem or processor.
// Large message histories with no saved memories must cost no JSON decoding.
it.each(['pending', 'recent'] as const)('does not parse unrelated messages during %s lookup', (mode) => {
  using db = new DatabaseSync(':memory:')
  db.exec(syncSchema + memoryTables)
  db.exec(`WITH RECURSIVE items(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM items WHERE n<250)
    INSERT INTO sync_revisions(stream,entity_id,revision,kind,payload,author,created_at,server_seq)
    SELECT 'project:demo', 'message-' || n, 1, 'message', '{"branch":"main"}', 'owner', datetime(), n FROM items`)
  let reads = 0
  db.function('->>', (value, key) => {
    reads++
    return JSON.parse(String(value))[String(key)] ?? null
  })
  const scope = { branch: 'main' }
  if (mode === 'pending') expect(indexPending(db, 'project:demo', scope)).toBe(0)
  else expect(searchMemories(db, 'project:demo', scope).hits).toEqual([])
  expect(reads).toBe(0)
})
