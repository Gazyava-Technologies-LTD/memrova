import assert from 'node:assert/strict'
import { cache } from '/memrova/dist/apps/daemon/cache.js'
import { applyOwner } from '/memrova/dist/packages/sync/index.js'

const [home, goal] = process.argv.slice(2)
const stream = 'project:demo'
const original = 'a'.repeat(64)
const db = cache(home, true)
try {
  const saved = applyOwner(db, stream, {
    type: 'message.put',
    op_id: 'source',
    entity_id: original,
    base_rev: null,
    payload: {
      id: original,
      conversation_id: original,
      native_id: original,
      native_key: original,
      source: 'fixture',
      profile: 'demo',
      seq: 1,
      role: 'user',
      kind: 'text',
      occurred_at: '2026-01-02T03:04:05.000Z',
      redacted_text: goal,
      origin_type: 'export',
      branch: 'main',
    },
  })
  assert.equal(saved.outcome, 'applied')
  const handoff = applyOwner(db, stream, {
    type: 'handoff.save',
    op_id: 'handoff',
    entity_id: 'startup-fixture',
    base_rev: null,
    payload: {
      task_id: 'startup-fixture',
      branch: 'main',
      goal,
      done: [],
      checks: [],
      pending: [],
      failed_attempts: [],
      dirty_paths: [],
      next: 'Check the synthetic evidence.',
      sources: [original],
    },
  })
  assert.equal(handoff.outcome, 'applied')
} finally {
  db.close()
}
