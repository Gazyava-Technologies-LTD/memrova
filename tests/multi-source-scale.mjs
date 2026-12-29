import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, cpus, release, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'

if (process.platform !== 'linux') throw new Error('This benchmark requires Linux and procfs')

const { values } = parseArgs({ options: { rows: { type: 'string' }, 'idle-seconds': { type: 'string' } } })
const rows = Number(values.rows ?? '4000')
const idleSeconds = Number(values['idle-seconds'] ?? '45')
assert(
  Number.isSafeInteger(rows) && rows >= 1000 && rows <= 8000,
  'Choose 1,000 to 8,000 rows per Gemini profile',
)
assert(
  Number.isSafeInteger(idleSeconds) && idleSeconds >= 1 && idleSeconds <= 600,
  'Choose 1 to 600 idle seconds',
)
const { invoke } = await import('../dist/apps/daemon/ipc.js')
const cli = resolve('dist/apps/cli/index.js')
assert(existsSync(cli), 'Build Memrova first')
const clockHz = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim())
assert(Number.isSafeInteger(clockHz) && clockHz > 0)

const temp = realpathSync(tmpdir())
const base = realpathSync(mkdtempSync(join(temp, 'memrova-multi-scale-')))
const root = join(base, 'project')
const home = join(base, 'storage')
const config = join(base, 'sources.json')
const project = 'scale'
const stream = `project:${project}`
const opencode = join(base, 'opencode.db')
const claude = join(base, 'claude')
const codex = join(base, 'codex')
const claudeLog = join(claude, 'projects', 'project', 'delayed.jsonl')
const codexLog = join(codex, 'sessions', 'rollout.jsonl')
const gems = ['gemini-first', 'gemini-second'].map((profile) => {
  const path = join(base, profile)
  const projectPath = join(path, 'tmp', project)
  return {
    profile,
    path,
    projectPath,
    log: join(projectPath, 'chats', 'session-2026-01-01T10-00-1a2b3c4d.jsonl'),
  }
})
const openRows = rows * 2
const claudeRows = Math.ceil(rows / 4)
const walBatches = 120
const walBatchSize = 4
const walIntervalMs = 180
const claudeDelayMs = 2500
const draftRows = 32
const textTail = ' Synthetic release notes describe records, retry behavior and observable results.'.repeat(5)
const checkpoint = 'scale-checkpoint'
const anchorText = 'Synthetic checkpoint anchor for the collection benchmark'
const jsonl = (row) => JSON.stringify(row) + '\n'
const counts = [1, rows + 1, rows + 1, openRows + walBatches * walBatchSize, claudeRows]
const profiles = ['codex-anchor', ...gems.map(({ profile }) => profile), 'opencode-scale', 'claude-delayed']
const report = {
  system: {
    linux: release(),
    node: process.version,
    cpu: cpus()[0]?.model,
    available_threads: availableParallelism(),
    clock_ticks_per_second: clockHz,
  },
  fixture: {
    rows_by_profile: Object.fromEntries(profiles.map((profile, i) => [profile, counts[i]])),
    gemini_rewound_per_profile: draftRows,
    wal_batches: walBatches,
    wal_rows_per_batch: walBatchSize,
    wal_interval_ms: walIntervalMs,
    claude_delay_ms: claudeDelayMs,
  },
}
const rounded = (n) => Math.round(n * 100) / 100

function publish(file, contents) {
  const temporary = file + '.pending'
  writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 })
  renameSync(temporary, file)
}

function prepareFixtures(db) {
  for (const dir of [root, dirname(codexLog), dirname(claudeLog), ...gems.map(({ log }) => dirname(log))])
    mkdirSync(dir, { recursive: true })
  writeFileSync(
    config,
    JSON.stringify({
      version: 1,
      sources: [
        { source: 'codex', profile: profiles[0], path: codex },
        ...gems.map(({ profile, path }) => ({
          source: 'gemini-cli',
          profile,
          path,
          harness_version: '0.74.1',
        })),
        { source: 'opencode', profile: profiles[3], path: opencode, harness_version: '2.6.7' },
        { source: 'claude-code', profile: profiles[4], path: claude },
      ],
    }),
    { mode: 0o600 },
  )
  writeFileSync(
    codexLog,
    jsonl({ type: 'session_meta', payload: { id: 'scale-anchor', cwd: root, git: { branch: 'main' } } }),
  )
  for (const entry of gems) {
    writeFileSync(join(entry.path, 'projects.json'), JSON.stringify({ projects: { [root]: project } }))
    writeFileSync(join(entry.projectPath, '.project_root'), root)
    entry.header = jsonl({
      sessionId: '1a2b3c4d-scale',
      projectHash: createHash('sha256').update(root).digest('hex'),
      kind: 'main',
      startTime: new Date().toISOString(),
    })
    writeFileSync(entry.log, entry.header)
  }
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    CREATE TABLE migration(id TEXT PRIMARY KEY);
    INSERT INTO migration VALUES('20261220221803_clear_env_secret');
    CREATE TABLE session_v2(id TEXT PRIMARY KEY,project_id TEXT,directory TEXT,version TEXT,parent_id TEXT,
      workspace_id TEXT,fork_session_id TEXT,fork_boundary TEXT,revert TEXT,time_created INT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,time_created INT,data TEXT,type TEXT,seq INT);
    CREATE UNIQUE INDEX ordered ON session_message(session_id,seq);
    CREATE TABLE session_part(ordinal INT,message_id TEXT,session_id TEXT,data TEXT,type TEXT);
    CREATE INDEX parts ON session_part(message_id,ordinal)`)
  db.prepare(
    "INSERT INTO session_v2 VALUES('scale-session','global',?,'2.6.7',NULL,NULL,NULL,NULL,NULL,?)",
  ).run(root, Date.now() - 60_000)
  report.system.sqlite = db.prepare('SELECT sqlite_version() AS version').get().version
}

function publishGemini(entry) {
  const timestamp = new Date().toISOString()
  const message = (id, text) => jsonl({ type: 'user', id, timestamp, content: [{ text }] })
  const records = [entry.header]
  for (let i = 0; i < rows; i++)
    records.push(message(`row-${i}`, `${entry.profile} original ${i}.${textTail}`))
  for (let i = 0; i < draftRows; i++)
    records.push(message(`draft-${i}`, `discardedgeminidraft ${i}.${textTail}`))
  records.push(jsonl({ $rewindTo: 'draft-0' }), message('after-rewind', `${entry.profile} rewindreplacement`))
  publish(entry.log, records.join(''))
}

function publishClaude() {
  const timestamp = new Date().toISOString()
  const records = []
  for (let i = 0; i < claudeRows; i++) {
    records.push(
      jsonl({
        type: 'user',
        uuid: `row-${i}`,
        sessionId: 'delayed-scale',
        cwd: root,
        gitBranch: 'main',
        timestamp,
        message: {
          role: 'user',
          content: [
            {
              type: 'text',
              text: i === claudeRows - 1 ? 'delayedclaudefinal' : `Claude delayed row ${i}.${textTail}`,
            },
          ],
        },
      }),
    )
  }
  publish(claudeLog, records.join(''))
}

function openWriter(db) {
  let seq = 0
  const insert = db.prepare("INSERT INTO session_message VALUES(?,'scale-session',?,?,'user',?)")
  return (count) => {
    const now = Date.now()
    db.exec('BEGIN')
    try {
      for (let i = 0; i < count; i++) {
        seq++
        const text = seq === counts[3] ? 'opencodewalfinal' : `OpenCode row ${seq}.${textTail}`
        insert.run(`row-${seq}`, now, JSON.stringify({ time: { created: now }, text }), seq)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

async function withDaemon(exercise) {
  const start = performance.now()
  const child = spawn(
    process.execPath,
    [
      cli,
      'daemon',
      '--sources',
      config,
      '--local',
      '--root',
      root,
      '--project',
      project,
      '--branch',
      'main',
      '--home',
      home,
      '--json',
    ],
    {
      cwd: root,
      env: { HOME: base, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const closed = once(child, 'close')
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (data) => {
    stdout = (stdout + data).slice(-65536)
  })
  child.stderr.setEncoding('utf8').on('data', (data) => {
    stderr = (stderr + data).slice(-8192)
  })
  function alive() {
    assert.equal(child.exitCode, null, stderr)
    assert.equal(child.signalCode, null, stderr)
  }
  try {
    while (!stdout.includes('\n')) {
      alive()
      assert(performance.now() - start < 15000, 'Timed out waiting for daemon startup')
      await pause(5)
    }
    const started = JSON.parse(stdout.split('\n')[0])
    assert(started.local && started.collecting && started.stream === stream)
    return await exercise(child.pid, alive, rounded(performance.now() - start))
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 8000).unref()
    try {
      const [code, signal] = await closed
      assert.equal(signal, null, stderr)
      assert.equal(code, 0, stderr)
    } finally {
      clearTimeout(force)
    }
  }
}

async function collectors() {
  const { result } = await invoke(home, root, 'collector_status', { local: true })
  assert.deepEqual(
    result.collectors.map(({ index }) => index),
    profiles.map((_, i) => i + 1),
  )
  return result.collectors
}

async function waitReady(alive, accept, label) {
  const start = performance.now()
  for (;;) {
    alive()
    const status = await collectors()
    if (status.every((entry, i) => entry.state === 'ready' && accept(entry, i))) return status
    assert(performance.now() - start < 15000, `Timed out waiting for ${label}: ${JSON.stringify(status)}`)
    await pause(100)
  }
}

async function prepareCheckpoint(alive) {
  appendFileSync(
    codexLog,
    jsonl({
      type: 'response_item',
      timestamp: new Date().toISOString(),
      payload: {
        type: 'message',
        id: 'anchor-prompt',
        role: 'user',
        content: [{ type: 'input_text', text: anchorText }],
      },
    }),
  )
  await waitReady(alive, (entry, i) => entry.added === (i === 0 ? 1 : 0), 'the Codex calibration message')
  const found = (await invoke(home, root, 'search_chats', { query: anchorText })).result
  assert.equal(found.length, 1)
  const { result } = await invoke(home, root, 'handoff_save', {
    entity_id: checkpoint,
    op_id: checkpoint,
    base_rev: null,
    payload: {
      task_id: checkpoint,
      branch: 'main',
      goal: anchorText,
      done: [],
      checks: [],
      pending: [],
      failed_attempts: [],
      dirty_paths: [],
      next: 'Inspect the synthetic collection report',
      sources: [found[0].id],
    },
  })
  assert.equal(result.outcome, 'applied')
  return found[0].id
}

async function context(source) {
  const start = performance.now()
  try {
    const { result, pending } = await invoke(home, root, 'context_get', { task_id: checkpoint, budget: 3000 })
    assert.equal(result.state, 'resume')
    assert(result.text.includes(source))
    assert.equal(pending, 0)
    return { ms: performance.now() - start, outcome: 'ok' }
  } catch (error) {
    return {
      ms: performance.now() - start,
      outcome: error.name === 'AbortError' ? 'timeout' : 'error',
      error: error.message,
    }
  }
}

function latency(observations) {
  const replies = observations
    .filter(({ outcome }) => outcome === 'ok')
    .map(({ ms }) => ms)
    .sort((a, b) => a - b)
  return {
    attempts: observations.length,
    replies: replies.length,
    timeouts: observations.filter(({ outcome }) => outcome === 'timeout').length,
    errors: observations.filter(({ outcome }) => outcome === 'error').length,
    first_failure: observations.find(({ error }) => error)?.error ?? null,
    p95_ms: replies.length < 100 ? null : rounded(replies[Math.ceil(replies.length * 0.95) - 1]),
    max_reply_ms: replies.length ? rounded(replies.at(-1)) : null,
    max_attempt_ms: observations.length ? rounded(Math.max(...observations.map(({ ms }) => ms))) : null,
  }
}

function processSample(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  const fields = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/)
  const status = readFileSync(`/proc/${pid}/status`, 'utf8')
  const kib = (name) => {
    const value = Number(status.match(new RegExp(`^${name}:\\s+(\\d+) kB$`, 'm'))?.[1])
    assert(Number.isSafeInteger(value), `Missing ${name} for the daemon`)
    return value
  }
  return {
    time: performance.now(),
    ticks: Number(fields[11]) + Number(fields[12]),
    reaped: Number(fields[13]) + Number(fields[14]),
    rss: kib('VmRSS'),
    highWater: kib('VmHWM'),
  }
}

function resources(samples) {
  const first = samples[0]
  const last = samples.at(-1)
  const seconds = (last.time - first.time) / 1000
  const cpu = (last.ticks - first.ticks) / clockHz
  const reaped = (last.reaped - first.reaped) / clockHz
  return {
    seconds: rounded(seconds),
    samples: samples.length,
    cpu_seconds_daemon: rounded(cpu),
    cpu_seconds_reaped_children: rounded(reaped),
    cpu_pct_one_core: rounded((100 * (cpu + reaped)) / seconds),
    rss_mean_kib: rounded(samples.reduce((sum, entry) => sum + entry.rss, 0) / samples.length),
    rss_max_sampled_kib: Math.max(...samples.map(({ rss }) => rss)),
    rss_high_water_process_kib: last.highWater,
  }
}

async function measureLoad(pid, alive, source, write, db) {
  const start = performance.now()
  const samples = [processSample(pid)]
  const replies = []
  const complete = Array(profiles.length).fill(null)
  complete[0] = 0
  let statusTimeouts = 0
  let nextStatus = start
  let producerError
  let finished = false
  const producer = new AbortController()
  const wait = (ms) => pause(ms, undefined, { signal: producer.signal })
  const writers = Promise.all([
    (async () => {
      await wait(claudeDelayMs)
      publishClaude()
      report.fixture.claude_published_ms = rounded(performance.now() - start)
    })(),
    (async () => {
      for (let i = 0; i < walBatches; i++) {
        await wait(walIntervalMs)
        write(walBatchSize)
      }
      report.fixture.wal_last_commit_ms = rounded(performance.now() - start)
    })(),
  ]).then(
    () => {
      finished = true
    },
    (error) => {
      if (!producer.signal.aborted) producerError = error
    },
  )
  try {
    for (const entry of gems) publishGemini(entry)
    write(openRows)
    report.fixture.bulk_published_ms = rounded(performance.now() - start)
    for (;;) {
      alive()
      if (producerError) throw producerError
      assert(
        performance.now() - start < 120000,
        `Timed out waiting for bulk collection: ${JSON.stringify(complete)}`,
      )
      replies.push(await context(source))
      if (performance.now() >= nextStatus) {
        const entries = await collectors().catch((error) => {
          if (error.name !== 'AbortError') throw error
          statusTimeouts++
          return []
        })
        const now = performance.now()
        for (const [i, entry] of entries.entries()) {
          assert(
            entry.added <= counts[i] && entry.updated === 0,
            `Unexpected collector counters: ${JSON.stringify(entry)}`,
          )
          if (entry.state === 'ready' && entry.added === counts[i]) complete[i] ??= rounded(now - start)
        }
        nextStatus = now + 250
        samples.push(processSample(pid))
        if (finished && complete.every((ms) => ms !== null)) break
      }
      await wait(20)
    }
  } finally {
    producer.abort()
    await writers
    samples.push(processSample(pid))
    report.load = {
      ...resources(samples),
      context: latency(replies),
      status_timeouts: statusTimeouts,
      observed_complete_ms: Object.fromEntries(profiles.map((profile, i) => [profile, complete[i]])),
    }
  }
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  const result = report.load.context
  assert.equal(
    result.timeouts + result.errors + statusTimeouts,
    0,
    'The daemon failed or timed out under load',
  )
  assert.notEqual(result.p95_ms, null, 'Need at least 100 successful overlapping context requests')
}

function archive() {
  using db = new DatabaseSync(join(home, 'local.db'), { readOnly: true })
  const messages = db.prepare('SELECT id,payload FROM messages WHERE stream=? ORDER BY id').all(stream)
  const tally = Object.fromEntries(profiles.map((profile) => [profile, 0]))
  const revisions = db
    .prepare("SELECT count(*) AS amount FROM sync_revisions WHERE stream=? AND kind='message'")
    .get(stream).amount
  assert.equal(db.prepare('SELECT count(*) AS amount FROM outbox').get().amount, 0)
  assert.equal(revisions, messages.length, 'Expected one stored revision per collected message')
  const digest = createHash('sha256')
  let totalBytes = 0
  let minBytes = Infinity
  let maxBytes = 0
  for (const { id, payload } of messages) {
    const { profile, redacted_text } = JSON.parse(payload)
    assert(Object.hasOwn(tally, profile), `Unexpected profile in Local Only cache: ${profile}`)
    tally[profile]++
    digest.update(jsonl([id, payload]))
    const bytes = Buffer.byteLength(redacted_text)
    totalBytes += bytes
    minBytes = Math.min(minBytes, bytes)
    maxBytes = Math.max(maxBytes, bytes)
  }
  assert.deepEqual(tally, report.fixture.rows_by_profile)
  return {
    messages: messages.length,
    revisions,
    digest: digest.digest('hex'),
    message_bytes: {
      min: minBytes,
      mean: rounded(totalBytes / messages.length),
      max: maxBytes,
    },
  }
}

async function measureIdle(pid) {
  const samples = [processSample(pid)]
  const deadline = samples[0].time + idleSeconds * 1000
  while (performance.now() < deadline) {
    await pause(Math.max(0, Math.min(1000, deadline - performance.now())))
    samples.push(processSample(pid))
  }
  return resources(samples)
}

try {
  using db = new DatabaseSync(opencode)
  prepareFixtures(db)
  const write = openWriter(db)
  const baseline = await withDaemon(async (pid, alive, launchMs) => {
    report.cold = { launch_ms: launchMs }
    await waitReady(alive, (entry) => entry.added === 0, 'empty collectors')
    const source = await prepareCheckpoint(alive)
    const first = await context(source)
    report.cold.context = { ...first, ms: rounded(first.ms) }
    assert.equal(first.outcome, 'ok', first.error)
    const warmups = []
    for (let i = 0; i < 10; i++) warmups.push(await context(source))
    report.warmup = { ...latency(warmups), sum_ms: rounded(warmups.reduce((sum, row) => sum + row.ms, 0)) }
    assert.equal(report.warmup.replies, 10, 'Warmup context did not complete successfully')
    await measureLoad(pid, alive, source, write, db)
    const files = [
      codexLog,
      ...gems.map(({ log }) => log),
      claudeLog,
      opencode,
      opencode + '-wal',
      join(home, 'local.db'),
      join(home, 'local.db-wal'),
    ]
    report.fixture.bytes = Object.fromEntries(
      files.map((file) => [relative(base, file), statSync(file).size]),
    )
    for (const [query, expected] of [
      ['discardedgeminidraft', 0],
      ['rewindreplacement', 2],
      ['delayedclaudefinal', 1],
      ['opencodewalfinal', 1],
    ]) {
      const { result } = await invoke(home, root, 'search_chats', { query })
      assert.equal(result.length, expected, query)
    }
    const saved = archive()
    report.archive = saved
    report.idle = await measureIdle(pid)
    assert.deepEqual(archive(), saved, 'Unchanged polling changed messages or revisions')
    return saved
  })
  await withDaemon(async (_, alive, launchMs) => {
    const start = performance.now()
    await waitReady(alive, (entry) => Boolean(entry.last_scan), 'an unchanged restart')
    const before = await collectors()
    await pause(1700)
    const after = await collectors()
    assert(
      [...before, ...after].every(
        ({ state, added, updated }) => state === 'ready' && added === 0 && updated === 0,
      ),
    )
    assert.deepEqual(archive(), baseline, 'Unchanged restart changed messages or revisions')
    report.unchanged_restart = {
      launch_ms: launchMs,
      observed_ms: rounded(performance.now() - start),
      added: 0,
      updated: 0,
    }
  })
  if (idleSeconds === 600) {
    assert(report.idle.rss_mean_kib * 1024 < 100_000_000, 'T17: mean idle RSS reached 100 MB')
    assert(report.idle.cpu_pct_one_core < 1, 'T17: average idle CPU reached 1% of one core')
    assert(report.load.context.p95_ms < 300, 'T17: context p95 reached 300 ms')
  }
} catch (error) {
  report.error = error.message
  throw error
} finally {
  console.log(JSON.stringify(report, null, 2))
  assert.equal(dirname(base), temp)
  rmSync(base, { recursive: true, force: true })
}
