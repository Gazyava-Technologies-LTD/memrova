import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { cpus, tmpdir, platform, arch } from 'node:os'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { connect, migrate, file } from '../dist/packages/database/index.js'
import { searchMessages } from '../dist/packages/database/messages.js'

const home = mkdtempSync(join(tmpdir(), 'memrova-scale-'))
const stream = 'project:bench'
const elapsed = (start) => Number((performance.now() - start).toFixed(3))
function measure(fn) {
  const cold = performance.now()
  fn(0)
  const cold_ms = elapsed(cold)
  const warm = performance.now()
  for (let n = 0; n < 10; n++) fn(n)
  const warm_ms = elapsed(warm)
  const samples = []
  for (let n = 0; n < 100; n++) {
    const start = performance.now()
    fn(n)
    samples.push(elapsed(start))
  }
  return { cold_ms, warm_ms, p95_ms: samples.sort((a, b) => a - b)[94], samples: samples.length }
}
try {
  migrate(home, ['bench'])
  const path = file(home, 'bench')
  const { db } = connect(path)
  const start = performance.now()
  db.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<1000000)
 INSERT INTO messages(stream,id,conversation_id,seq,redacted_text)
 SELECT 'project:bench',CAST(i AS TEXT),CAST(i/100 AS TEXT),i,'Проверка JSONL export error E'||(i%10000) FROM seq;`)
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const insert_ms = elapsed(start)
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n, 1000000)
  console.log(
    JSON.stringify({
      os: platform(),
      arch: arch(),
      cpu: cpus()[0].model,
      node: process.version,
      sqlite: db.prepare('SELECT sqlite_version() v').get().v,
      insert_ms,
      db_bytes: statSync(path).size,
      fts: measure((n) => {
        const rows = searchMessages(db, 'E' + n, 20, stream)
        assert.equal(rows.length, 20)
        assert(rows.every((row) => row.redacted_text.endsWith('E' + n)))
      }),
    }),
  )
  db.close()
  console.log(
    JSON.stringify({
      status: measure(() => {
        const data = execFileSync(process.execPath, [
          'dist/apps/cli/index.js',
          'status',
          '--home',
          home,
          '--json',
        ])
        assert.equal(JSON.parse(data).databases[1].messages, 1000000)
      }),
    }),
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
