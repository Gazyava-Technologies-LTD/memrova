import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { syncSchema } from '../packages/sync/schema.js'
import { memoryTables } from '../packages/search/schema.js'
import { indexPending, searchMemories } from '../packages/search/index.js'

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
