import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { cache } from '../dist/apps/daemon/cache.js'
import { invoke } from '../dist/apps/daemon/ipc.js'
import { scanOpenCode } from '../dist/packages/adapters/opencode-live.js'
import { hash } from '../dist/packages/adapters/shared.js'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-oc-scale-')))
const root = join(base, 'project')
const path = join(base, 'opencode.db')
const home = join(base, 'storage')
const count = 100_000
const profile = 'scale'
const conversation = 'ses_scale'
const conversationId = hash('opencode', profile, conversation)
const earlier = Date.now() - count - 60_000
const ms = (t) => Math.round((performance.now() - t) * 100) / 100
const raw = new DatabaseSync(path)

function prepare() {
  mkdirSync(root)
  raw.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE migration(id TEXT PRIMARY KEY);
    INSERT INTO migration VALUES('20261220221803_clear_env_secret');
    CREATE TABLE session_v2(id TEXT PRIMARY KEY,project_id TEXT,directory TEXT,version TEXT,parent_id TEXT,
       workspace_id TEXT,fork_session_id TEXT,fork_boundary TEXT,revert TEXT,time_created INT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,time_created INT,data TEXT,type TEXT,seq INT);
    CREATE UNIQUE INDEX ordered ON session_message(session_id,seq);
    CREATE TABLE session_part(ordinal INT,message_id TEXT,session_id TEXT,data TEXT,type TEXT);
    CREATE INDEX parts ON session_part(message_id,ordinal)`)
  raw
    .prepare("INSERT INTO session_v2 VALUES(?,'global',?,'2.6.7',NULL,NULL,NULL,NULL,NULL,?)")
    .run(conversation, root, earlier)
  const db = cache(home, true)
  try {
    scanOpenCode(db, { root, profile, project: 'demo', path, harnessVersion: '2.6.7' }, assert.fail, earlier)
    // Seed only the live reader's ledger. Measure reconciliation independently of bulk indexing.
    db.exec('BEGIN')
    raw.exec('BEGIN')
    const seen = db.prepare("INSERT INTO import_seen VALUES('demo',?,?,'log')")
    const add = raw.prepare("INSERT INTO session_message VALUES(?,?,?,?,'user',?)")
    for (let seq = 1; seq <= count + 1; seq++) {
      const key = 'msg_' + seq
      const text = 'Synthetic question ' + seq
      const created = earlier + seq
      add.run(key, conversation, created, JSON.stringify({ text, time: { created } }), seq)
      if (seq <= count) seen.run(hash(conversationId, key), hash('user', text))
    }
    raw.exec('COMMIT')
    db.exec('COMMIT')
    return () => {
      const created = Date.now()
      add.run(
        'msg_tail',
        conversation,
        created,
        JSON.stringify({ text: 'WAL arrival', time: { created } }),
        count + 2,
      )
    }
  } finally {
    db.close()
  }
}

async function measure(append) {
  const launched = performance.now()
  const child = spawn(
    process.execPath,
    [
      resolve('dist/apps/cli/index.js'),
      'daemon',
      '--local',
      '--home',
      home,
      '--root',
      root,
      '--project',
      'demo',
      '--branch',
      'main',
      '--source',
      'opencode',
      '--path',
      path,
      '--profile',
      profile,
      '--harness-version',
      '2.6.7',
      '--json',
    ],
    {
      cwd: root,
      env: { HOME: base, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  )
  const exit = once(child, 'close')
  try {
    const timeout = Date.now() + 120_000
    function alive() {
      assert.equal(child.exitCode, null)
      assert(Date.now() < timeout, 'Timed out waiting for reconciliation')
    }
    while (!existsSync(join(home, 'agent.sock'))) {
      alive()
      await pause(2)
    }
    const start = performance.now()
    const socketMs = ms(launched)
    const samples = []
    const warmups = []
    let firstMs,
      replies = 0,
      failures = 0,
      sweepMs,
      tail
    for (;;) {
      alive()
      const before = performance.now()
      const packet = await invoke(home, root, 'collector_status', { local: true }).catch((e) => {
        if (e.name !== 'AbortError') throw e
        failures++
      })
      const latency = ms(before)
      const first = firstMs === undefined
      if (first) firstMs = packet ? latency : null
      if (packet) {
        replies++
        const [status] = packet.result.collectors
        if (status.state === 'scanning' && !first) {
          if (warmups.length < 10) warmups.push(latency)
          else samples.push(latency)
        }
        assert.equal(status.updated, 0)
        if (status.added === 1 && tail === undefined) {
          sweepMs = ms(start)
          tail = performance.now()
          append()
        }
        if (status.added === 2) {
          assert.equal(status.state, 'ready')
          break
        }
      }
      await pause(12)
    }
    const tailMs = ms(tail)
    samples.sort((a, b) => a - b)
    const p95 = samples.length >= 100 ? samples[Math.ceil(samples.length * 0.95) - 1] : null
    console.log(
      JSON.stringify({
        known: count,
        socketMs,
        firstMs,
        warmups: warmups.length,
        warmupMs: Number(warmups.reduce((sum, value) => sum + value, 0).toFixed(2)),
        sweepMs,
        tailMs,
        samples: samples.length,
        replies,
        failures,
        p95,
        max: samples.at(-1) ?? null,
      }),
    )
    const db = new DatabaseSync(join(home, 'local.db'), { readOnly: true })
    try {
      assert.deepEqual(
        db
          .prepare('SELECT redacted_text FROM messages ORDER BY seq')
          .all()
          .map((row) => row.redacted_text),
        ['Synthetic question ' + (count + 1), 'WAL arrival'],
      )
      assert.equal(db.prepare('SELECT count(*) n FROM outbox').get().n, 0)
    } finally {
      db.close()
    }
    assert.equal(failures, 0, '5 s collector status timeout')
    assert.notEqual(p95, null, 'Need at least 100 status samples after warmup during reconciliation')
    assert(p95 < 500, 'Collector status p95 exceeded 500 ms')
  } finally {
    child.kill('SIGTERM')
    const [code, signal] = await exit
    assert.equal(signal, null)
    assert.equal(code, 0)
  }
}

try {
  await measure(prepare())
} finally {
  raw.close()
  rmSync(base, { recursive: true, force: true })
}
