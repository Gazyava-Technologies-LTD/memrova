import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { analytics } from '../apps/server/analytics.js'
import { messageSchema } from '../packages/database/messages.js'
import { memoryTables } from '../packages/search/schema.js'
import { syncSchema } from '../packages/sync/schema.js'

it('aggregates stored messages and context by stream without exposing their contents', () => {
  using db = new DatabaseSync(':memory:')
  db.exec(messageSchema + syncSchema + memoryTables)
  const add = db.prepare('INSERT INTO messages VALUES (?,?,?,0,?,?)')
  const insert = (stream: string, id: string, conversation: string, payload: object) =>
    add.run(stream, id, conversation, 'synthetic message body', JSON.stringify(payload))
  insert('global', 'a', 'session', {
    source: 'codex',
    model: 'gpt-5',
    occurred_at: '2026-03-31T23:59:59Z',
    kind: 'tool_call',
  })
  insert('global', 'b', 'session', {
    source: 'codex',
    occurred_at: '2026-03-31T23:59:59Z',
    kind: 'tool_result',
  })
  insert('global', 'c', 'old', { source: 'import', model: ' ', occurred_at: 'invalid' })
  insert('project:other', 'a', 'other-session', {
    source: 'claude-code',
    occurred_at: '2026-04-01T00:00:00Z',
  })
  const packet = db.prepare('INSERT INTO context_log VALUES (?,?,?,?,?,?)')
  const date = '2026-04-01T00:00:00.000Z'
  packet.run(
    'x',
    'global',
    date,
    date,
    date,
    JSON.stringify({ counter: 'utf8-byte-upper-bound', estimated_tokens: 80 }),
  )
  packet.run(
    'y',
    'global',
    date,
    null,
    null,
    JSON.stringify({ counter: 'different-counter', estimated_tokens: 999 }),
  )
  packet.run(
    'z',
    'project:other',
    date,
    date,
    null,
    JSON.stringify({ counter: 'utf8-byte-upper-bound', estimated_tokens: 300 }),
  )

  expect(analytics(db, 'global')).toEqual({
    totals: { messages: 3, conversations: 2, tool_calls: 1, tool_results: 1, undated_messages: 1 },
    sources: [
      { name: 'codex', messages: 2 },
      { name: 'import', messages: 1 },
    ],
    models: [
      { name: null, messages: 2 },
      { name: 'gpt-5', messages: 1 },
    ],
    activity: [{ day: '2026-03-31', messages: 2, conversation_id: 'session', message_id: 'a' }],
    context: { prepared: 2, sent: 1, acknowledged: 1, estimated_tokens: 80 },
    usage: { provider_tokens: null, cost: null, storage_history: null },
  })
  expect(analytics(db, 'project:other')).toMatchObject({
    totals: { messages: 1, conversations: 1 },
    activity: [{ day: '2026-04-01', conversation_id: 'other-session', message_id: 'a' }],
    context: { estimated_tokens: 300 },
  })
  expect(analytics(db, 'project:empty')).toMatchObject({
    totals: { messages: 0, conversations: 0 },
    sources: [],
    models: [],
    activity: [],
    context: { prepared: 0, sent: 0, acknowledged: 0, estimated_tokens: null },
  })
  db.prepare("DELETE FROM messages WHERE stream='global' AND id='a'").run()
  expect(analytics(db, 'global').activity).toEqual([
    { day: '2026-03-31', messages: 1, conversation_id: 'session', message_id: 'b' },
  ])
})
