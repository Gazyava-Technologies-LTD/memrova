import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { arch, cpus, platform, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, file, migrate } from '../dist/packages/database/index.js'
import { localConcepts, searchMemories } from '../dist/packages/search/index.js'

const home = mkdtempSync(join(tmpdir(), 'memrova-vector-scale-'))
const stream = 'project:bench'
const count = 100_000
const corpus = [
  ['Восстановление', 'Restore database backup'],
  ['Очередь', 'Drain offline sync queue'],
  ['компиляция', 'Fix build error'],
  ['Каталог', 'Check file directory'],
  ['права', 'Inspect user permission'],
  ['ветка', 'Resolve branch conflicts'],
  ['Клиент', 'Restart network client'],
  ['Поиск', 'Search message archive'],
]
const round = (n) => Number(n.toFixed(3))
const elapsed = (start) => round(performance.now() - start)
try {
  migrate(home, ['bench'])
  const path = file(home, 'bench')
  const { db, vectorVersion } = connect(path)
  try {
    assert(vectorVersion)
    const start = performance.now()
    const rev =
      db.prepare(`INSERT INTO sync_revisions(stream,entity_id,revision,kind,payload,author,created_at,server_seq)
      VALUES(?,?,1,?,?,'device','2026-01-01T00:00:00Z',?)`)
    const head = db.prepare('INSERT INTO sync_heads VALUES(?,?,1,0)')
    const link = db.prepare('INSERT INTO sync_sources VALUES(?,?,?)')
    const vector = db.prepare(
      'INSERT INTO memory_vectors SELECT key,?,?,?,? FROM memory_index WHERE stream=? AND entity_id=?',
    )
    // Populate query-side tables directly to isolate read latency from sync throughput.
    // Sort out-of-scope rows first. Applying LIMIT before evidence and branch
    // checks would return an empty page for every query in this corpus.
    db.exec('BEGIN')
    let length = 0
    for (let i = 0; i < count; i++) {
      const id = 'm' + String(i).padStart(6, '0')
      const evidence = 's' + id
      const branch = i < 10_000 ? 'other' : 'main'
      const originalBranch = i < 11_000 ? 'other' : 'main'
      const body =
        corpus[i % corpus.length][1] + ' in module ' + id + '. ' + 'Synthetic detail. '.repeat(i % 12)
      length += Buffer.byteLength(body)
      rev.run(
        stream,
        evidence,
        'message',
        JSON.stringify({ branch: originalBranch, redacted_text: body }),
        i * 2 + 1,
      )
      head.run(stream, evidence)
      rev.run(
        stream,
        id,
        'memory',
        JSON.stringify({
          kind: 'decision',
          body,
          status: 'inferred',
          branch,
          evidence: [{ message_id: evidence }],
        }),
        i * 2 + 2,
      )
      head.run(stream, id)
      link.run(stream, evidence, id)
      const inputHash = createHash('sha256').update(body).digest('hex')
      const features = localConcepts.encode(body)
      assert(features.some((n) => n > 0))
      assert.equal(
        vector.run(
          localConcepts.model,
          localConcepts.dimension,
          inputHash,
          new Uint8Array(features.buffer),
          stream,
          id,
        ).changes,
        1,
      )
      if (i % 2000 === 1999) db.exec('COMMIT; BEGIN')
    }
    db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)')
    console.log(
      JSON.stringify({
        os: [platform(), release(), arch()],
        cpu: cpus()[0].model,
        node: process.version,
        sqlite: process.versions.sqlite,
        vectorVersion,
        model: localConcepts.model,
        dimension: localConcepts.dimension,
        count,
        db_bytes: statSync(path).size,
        vector_bytes: count * 4 * localConcepts.dimension,
        mean_body_bytes: round(length / count),
        setup_ms: elapsed(start),
      }),
    )
    function sample(n) {
      const [translated, expected] = corpus[n % corpus.length]
      const lexical = Math.floor(n / corpus.length) % 2 === 1
      const query = lexical ? translated + ' ' + expected.split(' ')[0] : translated
      const start = performance.now()
      const result = searchMemories(db, stream, { branch: 'main', query, limit: 5 }, localConcepts)
      const ms = elapsed(start)
      assert.equal(result.mode, 'hybrid', query)
      assert.equal(result.hits.length, 5)
      for (const row of result.hits) {
        assert.equal(row.payload.branch, 'main')
        assert(Number(row.entity_id.slice(1)) >= 11_000)
        assert.equal(row.reasons.includes('fts5'), lexical)
        assert(row.payload.body.startsWith(expected), query)
        assert(row.reasons.includes('vector'))
      }
      return ms
    }
    const first_ms = sample(0)
    console.log(JSON.stringify({ first_ms }))
    const warmup_ms = round(Array.from({ length: 10 }, (_, i) => sample(i + 1)).reduce((a, b) => a + b))
    console.log(JSON.stringify({ warmup_ms }))
    const sorted = Array.from({ length: 100 }, (_, i) => sample(i)).sort((a, b) => a - b)
    console.log(
      JSON.stringify({
        samples: sorted.length,
        p50_ms: sorted[49],
        p95_ms: sorted[94],
        max_ms: sorted.at(-1),
      }),
    )
    assert(sorted[94] < 500, 'Hybrid p95 exceeded the 500 ms target')
  } finally {
    db.close()
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
