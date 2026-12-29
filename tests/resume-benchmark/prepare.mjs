// Offline only. Feed the exact same question and schema to each fresh session.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { initializeCache, applyOwner } from '../../dist/packages/sync/index.js'
import { prepareContext } from '../../dist/packages/memory/index.js'
import { cases, fields, order, question, records, schema } from './cases.mjs'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const branch = 'main'
const head = hash('demo commit').slice(0, 40)
const stream = 'project:demo'

function packet(task, transcript) {
  const db = new DatabaseSync(':memory:')
  try {
    initializeCache(db)
    const source = hash(transcript)
    function add(type, entity_id, payload) {
      const result = applyOwner(db, stream, { type, op_id: entity_id, entity_id, base_rev: null, payload })
      assert.equal(result.outcome, 'applied')
    }
    add('message.put', source, {
      id: source,
      conversation_id: hash(task.id),
      native_key: source,
      native_id: source,
      source: 'fixture',
      profile: 'demo',
      seq: 1,
      role: 'assistant',
      kind: 'text',
      occurred_at: '2026-12-29T12:00:00.000Z',
      origin_type: 'export',
      branch,
      redacted_text: transcript,
    })
    add('handoff.save', task.id, {
      task_id: task.id,
      branch,
      head,
      goal: task.goal,
      done: ['Use ' + task.chosen + '. ' + task.why],
      failed_attempts: [task.rejected],
      checks: [{ name: task.passed, result: 'passed', evidence: source }],
      pending: [],
      next: task.next,
      dirty_paths: [task.file],
      dirty_hashes: { [task.file]: hash('uncommitted edit') },
      sources: [source],
    })
    const context = prepareContext(db, stream, { branch, head, files: {} })
    assert.equal(context.state, 'resume')
    assert.match(context.text, /dirty_files_require_review/)
    // Keep the per-delivery UUID stable so every reproduction encodes the same text.
    const stable = hash('delivery ' + task.id)
      .slice(0, 32)
      .replace(/(.{8})(.{4}).(.{3}).(.{3})(.{12})/, '$1-$2-4$3-8$4-$5')
    return 'Memrova (local only)\n' + context.text.replace(context.context_id, stable)
  } finally {
    db.close()
  }
}

const trials = cases.flatMap((task, index) => {
  const inputs = records(task)
  inputs.memrova = packet(task, inputs.chat)
  assert.deepEqual(order[index].toSorted(), Object.keys(inputs).sort())
  return order[index].map((method) => {
    const record = inputs[method]
    for (const field of fields) assert.ok(record.includes(task[field]), task.id + ' ' + method + ' ' + field)
    return { task: task.id, method, prompt: question + '\n\n' + record, bytes: Buffer.byteLength(record) }
  })
})
assert.equal(new Set(trials.map((t) => t.prompt)).size, 12)
const fixture = JSON.stringify({ schema, trials }, null, 2) + '\n'
if (process.argv.includes('--check')) {
  const { default: measurements } = await import('./measurements.json', { with: { type: 'json' } })
  assert.equal(hash(fixture), measurements.promptsSha256, 'The generated inputs differ from the measured run')
  console.log('All 12 inputs and the response schema match the measured fixture.')
} else process.stdout.write(fixture)
