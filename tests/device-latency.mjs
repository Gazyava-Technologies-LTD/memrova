// Run only from tests/devices-linux.sh with MEMROVA_BENCHMARK=1.
import { strict as assert } from 'node:assert'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { invoke } from '../dist/apps/daemon/ipc.js'
import { connect } from '../dist/packages/database/index.js'

const home = process.env.MEMROVA_DISPOSABLE_HOME
assert(home && home === process.env.HOME)
const [url, source] = process.argv.slice(2)
assert.equal(new URL(url).hostname, '127.0.0.1')
const a = join(home, 'a'),
  b = join(home, 'b'),
  root = join(home, 'demo')
const now = () => performance.now()
function summary(values) {
  assert.equal(values.length, 111)
  const sorted = values.slice(11).sort((a, b) => a - b)
  return {
    first_ms: values[0],
    warmup_sum_ms: values.slice(1, 11).reduce((a, b) => a + b),
    samples: sorted.length,
    p95_ms: sorted[94],
    max_ms: sorted[99],
  }
}
async function measure(func) {
  const values = []
  for (let i = 0; i < 111; i++) {
    const start = now()
    await func(i)
    values.push(now() - start)
  }
  return summary(values)
}
const http = await measure(async () => {
  const response = await fetch(url + '/health', { signal: AbortSignal.timeout(4000) })
  assert.equal((await response.json()).ok, true)
})
const pending = await invoke(a, root, 'memory_remember', {
  entity_id: 'format',
  op_id: 'format',
  payload: {
    kind: 'decision',
    status: 'unverified',
    body: 'Export JSONL data',
    evidence: [{ message_id: source }],
  },
})
assert.equal(pending.result.outcome, 'pending')
const path = join(home, 'history', 'projects', 'test', 'transfer.jsonl')
const handles = [join(a, 'cache.db'), join(home, 'server', 'projects', 'demo.db'), join(b, 'cache.db')].map(
  (p) => connect(p, false, true).db,
)
try {
  const queries = handles.map((db) =>
    db.prepare(
      "SELECT redacted_text FROM messages WHERE stream='project:demo' AND redacted_text LIKE 'transfer%'",
    ),
  )
  const dates = new Map()
  const started = now()
  let next = started
  // Sampling the three databases read-only bounds observation accuracy by the polling interval.
  for (;;) {
    if (dates.size < 111 && now() >= next) {
      const token = 'transfer' + dates.size
      const record = {
        type: 'user',
        sessionId: 'latency',
        uuid: token,
        cwd: root,
        gitBranch: 'main',
        message: { content: token },
        timestamp: new Date().toISOString(),
      }
      dates.set(token, [now()])
      appendFileSync(path, JSON.stringify(record) + '\n')
      next = now() + 113
    }
    for (const [index, query] of queries.entries()) {
      const rows = query.all()
      for (const row of rows) dates.get(row.redacted_text)[index + 1] ??= now()
    }
    if (dates.size === 111 && [...dates.values()].every((row) => row[3])) break
    assert(now() - started < 40_000, 'timed out waiting for a synthetic record')
    await sleep(20)
  }
  const elapsed = (start, end) => summary([...dates.values()].map((row) => row[end] - row[start]))
  console.log(
    JSON.stringify({
      http,
      collect: elapsed(0, 1),
      local_to_server: elapsed(1, 2),
      server_to_second: elapsed(2, 3),
      total: elapsed(0, 3),
    }),
  )
  for (const q of queries) assert.equal(q.all().length, 111)
  assert.equal((await invoke(b, root, 'search_chats', { query: 'transfer110' })).result.length, 1)
  const hybrid = await measure(async () => {
    const result = (await invoke(b, root, 'memory_search', { query: 'export JSONL' })).result
    assert.equal(result.mode, 'hybrid')
    assert.equal(result.hits[0].entity_id, 'format')
  })
  const context = await measure(async () => {
    const packet = await invoke(b, root, 'context_get', {})
    assert.equal(packet.result.state, 'resume')
    assert(packet.result.text.includes('missing.ts') && packet.result.text.includes(source))
    assert.equal(packet.pending, 0)
  })
  console.log(JSON.stringify({ hybrid, context }))
} finally {
  for (const db of handles) db.close()
}
