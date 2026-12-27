import assert from 'node:assert/strict'
import { cache } from '/memrova/dist/apps/daemon/cache.js'
import { applyOwner } from '/memrova/dist/packages/sync/index.js'

const db = cache(process.argv[2], true)
const stream = 'project:demo'
const id = 'a'.repeat(64)
const evidence = 'Synthetic startup evidence for OpenCode 2.6.7'
try {
  assert.equal(applyOwner(db, stream, {
    type: 'message.put', op_id: 'source', entity_id: id, base_rev: null,
    payload: {
      id, conversation_id: id, native_id: id, native_key: id,
      source: 'fixture', profile: 'demo', seq: 1, role: 'user', kind: 'text',
      occurred_at: '2026-01-02T03:04:05.000Z', redacted_text: evidence,
      origin_type: 'export', branch: 'main',
    },
  }).outcome, 'applied')
  assert.equal(applyOwner(db, stream, {
    type: 'handoff.save', op_id: 'handoff', entity_id: 'task', base_rev: null,
    payload: {
      task_id: 'task', branch: 'main', goal: evidence, done: [], checks: [], pending: [],
      failed_attempts: [], dirty_paths: [], next: 'Check the fixture', sources: [id],
    },
  }).outcome, 'applied')
} finally {
  db.close()
}
