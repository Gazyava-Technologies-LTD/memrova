import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { restoreBackup, verifyBackup } from '../dist/packages/backup/index.js'
import { onlineBackup } from '../dist/packages/backup/online.js'
import { migrate, file, connect } from '../dist/packages/database/index.js'
import { searchMessages } from '../dist/packages/database/messages.js'

const base = mkdtempSync(join(tmpdir(), 'memrova-large-backup-'))
try {
  const home = join(base, 'server')
  migrate(home, ['test'])
  const directory = join(base, 'backups')
  mkdirSync(directory, { mode: 0o700 })
  const journal = { path: join(base, 'deletions.mrv'), key: randomBytes(32) }
  const db = connect(file(home, 'test'), false).db
  try {
    db.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<34500)
      INSERT INTO messages(stream,id,conversation_id,seq,redacted_text)
      SELECT 'project:test',CAST(i AS TEXT),'one',i, 'message ' || i || ' ' || printf('%03900d', i) FROM seq;`)
  } finally {
    db.close()
  }
  const before = performance.now()
  const result = await onlineBackup(home, directory, journal, false)
  const archive = join(directory, result.archive)
  const bytes = statSync(archive).size
  assert(bytes > 128 * 1024 * 1024)
  assert.equal(verifyBackup(archive, journal.key).databases.length, 2)
  const target = join(base, 'recovered')
  restoreBackup(archive, target, journal.key, journal.path)
  const restored = connect(file(target, 'test'), false, true).db
  try {
    assert.equal(restored.prepare('SELECT count(*) n FROM messages').get().n, 34500)
    assert.equal(searchMessages(restored, 'message 34500', 1, 'project:test')[0].id, '34500')
  } finally {
    restored.close()
  }
  const elapsed = Math.round(performance.now() - before)
  const fd = openSync(archive, 'r+')
  try {
    const byte = Buffer.alloc(1)
    assert.equal(readSync(fd, byte, 0, 1, bytes - 1), 1)
    byte[0] ^= 1
    assert.equal(writeSync(fd, byte, 0, 1, bytes - 1), 1)
  } finally {
    closeSync(fd)
  }
  const damaged = join(base, 'damaged')
  assert.throws(() => restoreBackup(archive, damaged, journal.key, journal.path), /authentication failed/)
  assert.equal(existsSync(damaged), false)
  console.log(
    JSON.stringify({
      bytes,
      elapsed_ms: elapsed,
      rows: 34500,
      tamper_rejected: true,
      peak_rss_kib: process.resourceUsage().maxRSS,
    }),
  )
} finally {
  rmSync(base, { recursive: true, force: true })
}
