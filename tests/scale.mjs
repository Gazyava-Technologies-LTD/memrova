import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { cpus, tmpdir, platform, arch } from 'node:os'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { connect, migrate, file } from '../dist/packages/database/index.js'
import { searchMessages } from '../dist/packages/database/messages.js'

const home = mkdtempSync(join(tmpdir(), 'memrova-scale-'))
const stream = 'project:bench'
const mixed = process.env.MEMROVA_MIXED === '1'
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
  // A deterministic long-tailed bilingual corpus. Vary length across the
  // same error code so a query does not always return the shortest fixture.
  if (mixed) {
    db.exec('CREATE TEMP TABLE fixtures(id INTEGER PRIMARY KEY, note TEXT) STRICT')
    const add = db.prepare('INSERT INTO fixtures VALUES(?,?)')
    const text = [
      'Проверь выгрузку записей при пустом проекте и повторном запуске. ',
      'Read packages/export/stream.ts and compare the output to the source records. ',
      'The test covers a changed branch, offline queue and an unresolved revision. ',
      'Сохрани ссылку на сообщение и проверь состояние до изменения файлов. ',
    ]
    for (let id = 0; id < 100; id++) {
      const lines = id < 60 ? 1 : id < 90 ? 7 : id < 99 ? 22 : 90
      add.run(id, Array.from({ length: lines }, (_, n) => text[(id + n) % text.length]).join(''))
    }
  }
  const start = performance.now()
  if (mixed)
    db.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<1000000)
 INSERT INTO messages(stream,id,conversation_id,seq,redacted_text)
 SELECT 'project:bench',CAST(i AS TEXT),CAST((i-1)/100 AS TEXT),i,
   note || 'JSONL export batch B' || (i%100) || ' error E' || (i%10000)
 FROM seq JOIN fixtures ON fixtures.id=(((i-1)/10000 + i) % 100);`)
  else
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
      corpus: mixed ? 'mixed-v1' : 'short-v1',
      lengths_utf8: db
        .prepare(
          `SELECT min(n) AS shortest, round(avg(n), 2) AS mean, max(n) AS longest
        FROM (SELECT length(CAST(redacted_text AS BLOB)) n FROM messages)`,
        )
        .get(),
      fts: measure((n) => {
        const rows = searchMessages(db, 'E' + n, 20, stream)
        assert.equal(rows.length, 20)
        assert(rows.every((row) => row.redacted_text.endsWith('E' + n)))
      }),
    }),
  )
  if (mixed)
    console.log(
      JSON.stringify({
        batch_fts: measure((n) => {
          const token = 'B' + (n % 100)
          const matches = searchMessages(db, token, 20, stream)
          assert.equal(matches.length, 20)
          assert(matches.every((row) => row.redacted_text.includes('batch ' + token + ' ')))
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
  if (process.env.MEMROVA_SNAPSHOT === '1') {
    const { createBackup, createDeletionJournal, restoreBackup } =
      await import('../dist/packages/backup/index.js')
    const scratch = mkdtempSync(join(tmpdir(), 'memrova-scale-recovery-'))
    try {
      const key = randomBytes(32)
      const archive = join(scratch, 'snapshot.mrv')
      const journal = join(scratch, 'journal.mrv')
      const fresh = join(scratch, 'restored')
      const start = performance.now()
      const manifest = createBackup(home, archive, key)
      const verified_ms = elapsed(start)
      assert.equal(manifest.databases.length, 2)
      createDeletionJournal(home, journal, key)
      const restore = performance.now()
      restoreBackup(archive, fresh, key, journal)
      const restored_ms = elapsed(restore)
      const restored = connect(file(fresh, 'bench'), false, true).db
      try {
        assert.equal(restored.prepare('SELECT count(*) n FROM messages').get().n, 1000000)
        const rows = searchMessages(restored, 'E9999', 20, stream)
        assert.equal(rows.length, 20)
        assert(rows.every((row) => row.redacted_text.endsWith('E9999')))
      } finally {
        restored.close()
      }
      console.log(
        JSON.stringify({
          snapshot: {
            bytes: statSync(archive).size,
            verified_ms,
            restored_ms,
            peak_rss_kib: process.resourceUsage().maxRSS,
          },
        }),
      )
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
