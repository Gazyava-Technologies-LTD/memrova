import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'

if (process.platform !== 'linux') process.exit(0)
let cli = resolve('dist/apps/cli/index.js')
const base = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-multi-')))
const root = join(base, 'project')
const foreign = join(base, 'unapproved')
const home = join(base, 'storage')
const stream = 'project:demo'
const socket = join(home, 'agent.sock')
const config = join(base, 'sources.json')
const claude = join(base, 'claude')
const codex = join(base, 'codex')
const openCode = join(base, 'opencode.db')
const gemini = join(base, 'gemini')
const claudeLog = join(claude, 'projects', 'project', 'session.jsonl')
const codexLog = join(codex, 'sessions', 'rollout.jsonl')
const geminiProject = join(gemini, 'tmp', 'project')
const geminiLog = join(geminiProject, 'chats', 'session-2026-01-01T10-00-1a2b3c4d.jsonl')
const common = ['--home', home, '--json']
const env = { HOME: base, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' }
const execute = promisify(execFile)
const profiles = {
  'claude-code': 'claude-test',
  codex: 'codex-test',
  opencode: 'oc-test',
  'gemini-cli': 'gemini-test',
}
const text = (source, phase) => 'multisource ' + source + ' ' + phase
const jsonl = (...rows) => rows.map((row) => JSON.stringify(row) + '\n').join('')

async function until(label, probe) {
  const end = Date.now() + 10_000
  for (;;) {
    const result = await probe()
    if (result) return result
    if (Date.now() >= end) throw new Error('Timed out waiting for ' + label)
    await setTimeout(100)
  }
}

async function commandAt(cwd, ...args) {
  const { stdout } = await execute(process.execPath, [cli, ...args, '--root', cwd, ...common], {
    cwd,
    env,
    timeout: 10_000,
  })
  return JSON.parse(stdout)
}
const command = (...args) => commandAt(root, ...args)

async function withDaemon(exercise, extra = [], collect = true) {
  const child = spawn(
    process.execPath,
    [
      cli,
      'daemon',
      '--local',
      ...(collect ? ['--sources', config] : []),
      '--root',
      root,
      '--project',
      'demo',
      '--branch',
      'main',
      ...extra,
      ...common,
    ],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const ended = once(child, 'close')
  let stdout = '',
    stderr = ''
  child.stdout.setEncoding('utf8').on('data', (text) => {
    stdout += text
  })
  child.stderr.setEncoding('utf8').on('data', (text) => {
    stderr += text
  })
  let failure
  try {
    const state = await until('multi-source daemon', () => {
      assert.equal(child.exitCode, null, stderr)
      const newline = stdout.indexOf('\n')
      return newline >= 0 ? JSON.parse(stdout.slice(0, newline)) : undefined
    })
    assert.equal(state.stream, stream)
    assert.equal(state.local, true)
    assert.equal(state.collecting, collect)
    assert.ok(existsSync(socket))
    await exercise()
  } catch (error) {
    failure = error
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const [exitCode, signal] = await ended
    try {
      assert.equal(signal, null, stderr)
      assert.equal(exitCode, 0, stderr)
      assert.ok(!existsSync(socket))
    } catch (cleanup) {
      if (failure) throw new AggregateError([failure, cleanup], 'Collection and shutdown both failed')
      throw cleanup
    }
  }
  if (failure) throw failure
}

function readCache(read) {
  const db = new DatabaseSync(join(home, 'local.db'), { readOnly: true, timeout: 5000 })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function rows() {
  return readCache((db) =>
    db
      .prepare('SELECT payload FROM messages WHERE stream=? ORDER BY id')
      .all(stream)
      .map((row) => JSON.parse(row.payload)),
  )
}

function prepareOpenCode() {
  const db = new DatabaseSync(openCode)
  try {
    db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE migration(id TEXT PRIMARY KEY);
      INSERT INTO migration VALUES('20261220221803_clear_env_secret');
      CREATE TABLE session_v2(id TEXT PRIMARY KEY,project_id TEXT,directory TEXT,version TEXT,
        parent_id TEXT,workspace_id TEXT,fork_session_id TEXT,fork_boundary TEXT,revert TEXT,time_created INT);
      CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,time_created INT,data TEXT,type TEXT,seq INT);
      CREATE TABLE session_part(ordinal INT,message_id TEXT,session_id TEXT,data TEXT,type TEXT);
    `)
    db.prepare(
      `INSERT INTO session_v2(id,project_id,directory,version,time_created)
      VALUES('session-oc','project-oc',?,'2.6.7',?)`,
    ).run(root, Date.now() - 120_000)
  } finally {
    db.close()
  }
}

function append(phase, seq, time = Date.now(), withReply = false) {
  const timestamp = new Date(time).toISOString()
  const claudeRow = (role, body, parentUuid) => ({
    type: role,
    uuid: phase + '-' + role,
    parentUuid,
    sessionId: 'claude-session',
    cwd: root,
    gitBranch: 'main',
    timestamp,
    message: { role, content: [{ type: 'text', text: body }] },
  })
  const user = claudeRow('user', text('claude', phase))
  appendFileSync(
    claudeLog,
    withReply ? jsonl(user, claudeRow('assistant', text('claude answer', phase), user.uuid)) : jsonl(user),
  )
  appendFileSync(
    codexLog,
    jsonl({
      type: 'response_item',
      timestamp,
      payload: {
        type: 'message',
        id: phase,
        role: 'user',
        content: [{ type: 'input_text', text: text('codex', phase) }],
      },
    }),
  )
  const db = new DatabaseSync(openCode)
  try {
    db.prepare(
      `INSERT INTO session_message(id,session_id,time_created,data,type,seq)
      VALUES(?,'session-oc',?,?, 'user',?)`,
    ).run(phase, time, JSON.stringify({ time: { created: time }, text: text('opencode', phase) }), seq)
  } finally {
    db.close()
  }
  appendFileSync(
    geminiLog,
    jsonl({
      type: 'user',
      id: phase,
      timestamp,
      content: [{ text: text('gemini', phase) }],
    }),
  )
}

const terms = (phase) => [
  ['claude-code', text('claude', phase)],
  ['codex', text('codex', phase)],
  ['opencode', text('opencode', phase)],
  ['gemini-cli', text('gemini', phase)],
]
async function checkSearch(phase) {
  await Promise.all(
    terms(phase).map(async ([source, query]) => {
      const found = await command('search', query)
      assert.equal(found.stream, stream)
      assert.equal(found.result.length, 1, query)
      const [message] = found.result
      assert.equal(message.source, source)
      assert.equal(message.profile, profiles[source])
      assert.equal(message.redacted_text, query)
      assert.equal(message.origin_type, 'log')
    }),
  )
}

async function checkCollectors() {
  const state = await command('collectors')
  const collectors = state.result.collectors
  assert.deepEqual(
    collectors.map(({ index, source, state }) => ({ index, source, state })),
    Object.keys(profiles).map((source, i) => ({ index: i + 1, source, state: 'ready' })),
  )
  for (const { added, updated } of collectors) {
    assert.ok(Number.isInteger(added) && added >= 0)
    assert.ok(Number.isInteger(updated) && updated >= 0)
  }
  const encoded = JSON.stringify(state)
  assert.ok(!encoded.includes(base))
  for (const profile of Object.values(profiles)) assert.ok(!encoded.includes(profile))
}

async function collectProfile() {
  for (const dir of [
    root,
    foreign,
    join(claude, 'projects', 'project'),
    join(codex, 'sessions'),
    join(geminiProject, 'chats'),
  ])
    mkdirSync(dir, { recursive: true })
  writeFileSync(
    config,
    JSON.stringify({
      version: 1,
      sources: [
        { source: 'claude-code', profile: profiles['claude-code'], path: claude, auto_checkpoint: true },
        { source: 'codex', profile: profiles.codex, path: codex },
        { source: 'opencode', profile: profiles.opencode, path: openCode, harness_version: '2.6.7' },
        { source: 'gemini-cli', profile: profiles['gemini-cli'], path: gemini, harness_version: '0.74.1' },
      ],
    }),
    { mode: 0o600, flag: 'wx' },
  )
  writeFileSync(
    codexLog,
    jsonl({ type: 'session_meta', payload: { id: 'codex-session', cwd: root, git: { branch: 'main' } } }),
  )
  writeFileSync(join(gemini, 'projects.json'), JSON.stringify({ projects: { [root]: 'project' } }))
  writeFileSync(join(geminiProject, '.project_root'), root)
  writeFileSync(
    geminiLog,
    jsonl({
      sessionId: '1a2b3c4d-fixture',
      projectHash: createHash('sha256').update(root).digest('hex'),
      kind: 'main',
      startTime: new Date(Date.now() - 120_000).toISOString(),
    }),
  )
  prepareOpenCode()
  append('before activation', 0, Date.now() - 60_000)

  await assert.rejects(
    command(
      'daemon',
      '--local',
      '--project',
      'demo',
      '--sources',
      config,
      '--sources-sha256',
      '0'.repeat(64),
    ),
    (error) => error.code === 2 && error.stdout === '' && !error.stderr.includes(base),
  )
  assert.ok(!existsSync(home))
  let baseline, checkpoint
  await withDaemon(async () => {
    assert.deepEqual(rows(), [])
    await setTimeout(10)
    append('public one', 1, Date.now(), true)
    await until('the four source messages and the Claude reply', () => rows().length === 5)
    await checkSearch('public one')
    await checkCollectors()
    const sourceDb = new DatabaseSync(openCode)
    try {
      const changed = async (state) => {
        const stats = (await command('collectors', '--local')).result.collectors
        assert.equal(stats.find((row) => row.source === 'gemini-cli').state, 'ready')
        return stats.find((row) => row.source === 'opencode').state === state
      }
      sourceDb.exec("INSERT INTO migration VALUES('99999999999999_drift')")
      await until('isolated schema failure', () => changed('blocked'))
      sourceDb.exec("DELETE FROM migration WHERE id='99999999999999_drift'")
      await until('OpenCode recovery', () => changed('ready'))
    } finally {
      sourceDb.close()
    }
    await assert.rejects(
      commandAt(foreign, 'collectors'),
      (error) => error.code === 1 && error.stdout === '' && !error.stderr.includes(base),
    )
    baseline = rows()
    const { result } = await command('handoff', 'get')
    assert.equal(result.length, 1)
    const [record] = result
    checkpoint = record
    assert.equal(record.payload.goal, text('claude', 'public one'))
    assert.deepEqual(record.payload.done, [text('claude answer', 'public one')])
    assert.deepEqual(
      record.payload.sources,
      baseline
        .filter((row) => row.source === 'claude-code')
        .sort((a, b) => a.seq - b.seq)
        .map((row) => row.id),
    )
  })

  append('public two', 2)
  await withDaemon(async () => {
    await until('all four later messages after restarting', () => rows().length === 9)
    await checkSearch('public one')
    await checkSearch('public two')
    await checkCollectors()
    assert.equal((await command('search', 'before activation')).result.length, 0)
    const checkpointAfter = (await command('handoff', 'get')).result
    assert.deepEqual(checkpointAfter, [checkpoint])
    const collected = rows()
    for (const previous of baseline) {
      assert.deepEqual(
        collected.find((row) => row.id === previous.id),
        previous,
      )
    }
    assert.equal(collected.length, 9)
    assert.equal(
      readCache(
        (db) =>
          db.prepare("SELECT count(*) n FROM sync_revisions WHERE stream=? AND kind='message'").get(stream).n,
      ),
      9,
    )
    assert.equal(
      readCache((db) => db.prepare('SELECT count(*) n FROM outbox').get().n),
      0,
    )
  })
  await withDaemon(async () => {
    const report = await command('collectors', '--local')
    assert.equal(report.result.collectors.length, 4)
    assert.ok(report.result.collectors.every((row) => row.state === 'suppressed' && !row.automatic))
    append('private gap', 3)
  }, ['--private'])
  await withDaemon(async () => {
    await checkCollectors()
    assert.equal(rows().length, 9)
    assert.equal((await command('search', 'private gap')).result.length, 0)
    assert.deepEqual((await command('handoff', 'get')).result, [checkpoint])
  })
  console.log(
    'One Local Only daemon collected four sources, saved one Claude checkpoint and restarted without duplicates.',
  )
  return { messages: rows(), checkpoint }
}

// The lifecycle harness replaces the installed CLI at the same path between
// stages. Keep the synthetic sources and the Local Only cache outside npm's prefix.
export async function installedCollectors(entry) {
  cli = entry
  const saved = await collectProfile()
  await withDaemon(async () => {
    const { result } = await command('collectors', '--local')
    assert.ok(result.collectors.every((row) => row.state === 'suppressed'))
  }, ['--private'])

  async function checkSaved() {
    assert.deepEqual(rows(), saved.messages)
    await checkSearch('public two')
    assert.deepEqual((await command('handoff', 'get')).result, [saved.checkpoint])
  }
  return {
    database: join(home, 'local.db'),
    async rollback() {
      // The old package can query the cache, but does not support --sources.
      await withDaemon(
        async () => {
          await checkSaved()
          append('rollback hidden', 4)
        },
        [],
        false,
      )
      console.log(
        'Rollback read nine messages and their original source-linked checkpoint without collectors.',
      )
    },
    async reinstall() {
      await withDaemon(async () => {
        await checkCollectors()
        await checkSaved()
        append('reinstalled public', 5)
        await until('four new messages after reinstall', () => rows().length === 13)
        await checkSearch('reinstalled public')
        assert.equal((await command('search', 'rollback hidden')).result.length, 0)
        assert.deepEqual((await command('handoff', 'get')).result, [saved.checkpoint])
        const current = rows()
        for (const row of saved.messages)
          assert.deepEqual(
            current.find((item) => item.id === row.id),
            row,
          )
        assert.equal(
          readCache((db) => db.prepare("SELECT count(*) n FROM sync_revisions WHERE kind='message'").get().n),
          13,
        )
        assert.equal(
          readCache((db) => db.prepare('SELECT count(*) n FROM outbox').get().n),
          0,
        )
      })
      console.log(
        'Reinstall resumed four collectors, excluded the private gap and kept all 13 messages at one revision.',
      )
    },
  }
}

if (import.meta.main) {
  try {
    await collectProfile()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}
