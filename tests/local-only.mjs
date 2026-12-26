import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

const work = process.argv[2]
assert.match(work, /^\/tmp\/memrova-local-only\.[A-Za-z0-9]+$/)
assert.equal(process.env.HOME, join(work, 'home'))
const root = join(work, 'project')
const home = join(work, 'storage')
const profileRoot = join(work, 'profile')
const profileProject = join(profileRoot, 'projects', 'fixture')
const ignored = join(root, 'hidden-project')
const transcript = join(profileProject, 'session.jsonl')
const localDb = join(home, 'local.db')
const linkedDb = join(home, 'cache.db')
const socket = join(home, 'agent.sock')
const cli = '/memrova/dist/apps/cli/index.js'
const project = 'local-only-fixture'
const stream = `project:${project}`
const endpoint = 'https://memrova-local-only.invalid'
const linkedText = 'linkedqueuefixture'
const allowedText = 'visiblefixtureprompt'
const replyText = 'visiblefixturereply'
const memoryText = 'localmemoryfixture'
const nextText = 'localhandofffixture'
const markers = {
  key: 'syntheticapikeycanary',
  url: 'syntheticurlcredentialcanary',
  hidden: 'syntheticignoredfoldercanary',
  image: 'syntheticimagedatacanary',
  document: 'syntheticdocumentcanary',
  internal: 'syntheticcontextcanary',
  private: 'syntheticprivateperiodcanary',
  paused: 'syntheticpausedperiodcanary',
  ipcWrite: 'syntheticforbiddenwritecanary',
}
const traceFiles = []
const appOutput = []

function traceArgs(path, command) {
  return ['-f', '-qq', '--kill-on-exit', '-e', 'trace=%network', '-o', path, ...command]
}

function tracePath(label) {
  const path = join(work, `trace-${traceFiles.length}-${label}`)
  traceFiles.push(path)
  return path
}

function cliArgs(args) {
  return [process.execPath, cli, ...args, '--home', home, '--root', root, '--json']
}

function run(args, { input, status = 0, message } = {}) {
  const trace = tracePath(args[0])
  const result = spawnSync('/usr/bin/strace', traceArgs(trace, cliArgs(args)), {
    encoding: 'utf8',
    input,
    timeout: 12_000,
  })
  assert.ifError(result.error)
  appOutput.push(result.stdout, result.stderr)
  assert.equal(result.status, status, `${args[0]} ${args[1] ?? ''}: ${result.stderr}`)
  if (status !== 0) {
    assert.equal(result.stdout, '')
    if (message) assert.match(result.stderr, message)
    return
  }
  return JSON.parse(result.stdout)
}

async function until(label, probe) {
  const limit = Date.now() + 10_000
  do {
    const result = probe()
    if (result) return result
    await sleep(100)
  } while (Date.now() < limit)
  throw new Error(`Timed out waiting for ${label}`)
}

async function withDaemon(mode, use) {
  const trace = tracePath(`daemon-${mode}`)
  const pidPath = join(work, `pid-${mode}`)
  const flags = mode === 'active' ? [] : [`--${mode}`]
  const args = [
    'daemon',
    '--local',
    '--project',
    project,
    '--branch',
    'main',
    '--source',
    'claude-code',
    '--path',
    profileRoot,
    '--profile',
    'approved-fixture',
    '--auto-checkpoint',
    ...flags,
  ]
  const command = [
    '/usr/bin/sh',
    '-c',
    'printf "%s\\n" "$$" > "$1"; shift; exec "$@"',
    'sh',
    pidPath,
    ...cliArgs(args),
  ]
  const child = spawn('/usr/bin/strace', traceArgs(trace, command), { stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  let stdout = '',
    stderr = ''
  child.stdout.setEncoding('utf8').on('data', (text) => {
    stdout += text
  })
  child.stderr.setEncoding('utf8').on('data', (text) => {
    stderr += text
  })
  try {
    const state = await until(`${mode} daemon startup`, () => {
      assert.equal(child.exitCode, null, stderr)
      const newline = stdout.indexOf('\n')
      if (newline >= 0) return JSON.parse(stdout.slice(0, newline))
    })
    assert.equal(state.stream, stream)
    assert.equal(state.local, true)
    assert.equal(state.foreground, true)
    assert.equal(state.collecting, true)
    assert.equal(state.automatic, mode === 'active')
    assert.ok(existsSync(socket))
    await use()
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      if (existsSync(pidPath)) {
        const pid = Number(readFileSync(pidPath, 'utf8'))
        assert.ok(Number.isInteger(pid) && pid > 1 && pid !== process.pid)
        try {
          process.kill(pid, 'SIGTERM')
        } catch (error) {
          if (error.code !== 'ESRCH') throw error
        }
      } else child.kill('SIGTERM')
    }
    const [status, signal] = await closed
    appOutput.push(stdout, stderr)
    assert.equal(signal, null, stderr)
    assert.equal(status, 0, stderr)
    assert.ok(!existsSync(socket), 'The local daemon released its own socket')
  }
}

function row(uuid, content, { cwd = root, role = 'user', parentUuid } = {}) {
  return (
    JSON.stringify({
      type: role,
      uuid,
      parentUuid,
      sessionId: 'approved-fixture',
      cwd,
      gitBranch: 'main',
      timestamp: new Date().toISOString(),
      message: { role, content },
    }) + '\n'
  )
}

function readDb(path, inspect) {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 })
  try {
    return inspect(db)
  } finally {
    db.close()
  }
}

function nonLocalCalls(trace) {
  return trace
    .split('\n')
    .filter((line) =>
      (line.match(/\bAF_[A-Z0-9_]+\b/g) ?? []).some(
        (family) => !['AF_UNIX', 'AF_LOCAL', 'AF_NETLINK', 'AF_UNSPEC'].includes(family),
      ),
    )
}

function sha(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function linkedFiles() {
  return ['', '-wal', '-shm'].map((suffix) => {
    const path = linkedDb + suffix
    return existsSync(path) ? sha(path) : null
  })
}

function assertNoMarkers(text, where) {
  for (const [label, marker] of Object.entries(markers)) {
    assert.ok(!text.includes(marker), `${label} marker leaked into ${where}`)
  }
}

const controlPath = join(work, 'control.trace')
const positiveControl = spawnSync(
  '/usr/bin/strace',
  traceArgs(controlPath, [
    process.execPath,
    '--input-type=module',
    '-e',
    `
  import net from 'node:net';
  const socket = net.connect({ host: '192.0.2.7', port: 9 });
  socket.once('connect', () => { socket.destroy(); process.exitCode = 1 });
  socket.once('error', (error) => {
    if (error.code !== 'ENETUNREACH') process.exitCode = 2;
  });
`,
  ]),
  { encoding: 'utf8', timeout: 5000 },
)
assert.ifError(positiveControl.error)
assert.equal(positiveControl.status, 0, positiveControl.stderr)
const control = readFileSync(controlPath, 'utf8')
assert.ok(nonLocalCalls(control).some((line) => /connect\(.*AF_INET.*192\.0\.2\.7.*ENETUNREACH/.test(line)))
console.log('Positive control: strace detected the blocked IPv4 connection attempt.')

mkdirSync(profileProject, { recursive: true })
mkdirSync(ignored, { recursive: true })
writeFileSync(join(root, '.memoryignore'), 'hidden-project/\n')
writeFileSync(transcript, '')
const linked = join(work, 'linked.jsonl')
writeFileSync(linked, row('linked', linkedText))
const importArgs = [
  'import',
  '--source',
  'claude-code',
  '--project',
  project,
  '--profile',
  'approved-fixture',
  '--consent',
]
assert.equal(run([...importArgs, '--path', linked]).added, 1)
assert.equal(run(['queue', '--project', project]).pending, 1)
const linkedBefore = linkedFiles()
writeFileSync(
  join(home, 'device.json'),
  JSON.stringify({ id: '00000000-0000-4000-8000-000000000001', url: endpoint }),
  { mode: 0o600 },
)

run(['sync', '--project', project, '--local'], { status: 2, message: /Local Only does not sync/ })
run(['setup', '--local', '--url', endpoint], { status: 2, message: /Local Only does not contact a server/ })

const search = (query) => run(['search', query])
const remember = (messageId, body, phase) =>
  JSON.stringify({
    entity_id: `memory-${phase}`,
    op_id: `memory-${phase}`,
    payload: { kind: 'fact', body, status: 'unverified', evidence: [{ message_id: messageId }] },
  })
let messageId
await withDaemon('active', async () => {
  appendFileSync(
    transcript,
    row('visible-user', [
      {
        type: 'text',
        text: `${allowedText}\napi_key=${markers.key}\nhttps://fixture:${markers.url}@example.invalid`,
      },
      { type: 'image', source: { type: 'base64', data: markers.image } },
      { type: 'document', source: { type: 'url', url: `${endpoint}/${markers.document}` } },
    ]) +
      row('visible-assistant', replyText, { role: 'assistant', parentUuid: 'visible-user' }) +
      row('hidden', markers.hidden, { cwd: ignored }) +
      row('internal', `<memrova-context>${markers.internal}</memrova-context>`),
  )

  const found = await until('watched public prompt', () => {
    const result = search(allowedText)
    if (result.result.length === 1) return result
  })
  assert.equal(found.local, true)
  assert.equal(found.last_pull, null)
  assert.equal(found.pending, 0)
  assert.match(found.result[0].redacted_text, /\[REDACTED\]/)
  messageId = found.result[0].id
  const automatic = await until('automatic local handoff', () => {
    const result = run(['context']).result
    if (result.state === 'resume') return result
  })
  assert.match(automatic.text, new RegExp(replyText))
  assert.match(automatic.text, /automatic_recovery_unverified/)
  assert.equal(
    run(['memory', 'add'], { input: remember(messageId, memoryText, 'active') }).result.outcome,
    'applied',
  )
  const memory = run(['memory', 'list', memoryText]).result.hits
  assert.equal(memory[0].payload.body, memoryText)
  assert.equal(memory[0].payload.evidence[0].message_id, messageId)

  const handoff = JSON.stringify({
    op_id: 'structured',
    entity_id: 'structured',
    base_rev: null,
    payload: {
      task_id: 'local-task',
      branch: 'main',
      goal: allowedText,
      done: [replyText],
      checks: [],
      pending: [],
      failed_attempts: [],
      dirty_paths: [],
      next: nextText,
      sources: [messageId],
    },
  })
  assert.equal(run(['handoff', 'save'], { input: handoff }).result.outcome, 'applied')
  assert.match(run(['context', 'local-task']).result.text, new RegExp(nextText))
  const hook = run(['hook'], { input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: root }) })
  assert.match(hook.hookSpecificOutput.additionalContext, /Memrova \(local only\)/)
  await sleep(1750)
})

for (const [mode, count] of [
  ['paused', 1],
  ['private', 2],
]) {
  await withDaemon(mode, async () => {
    appendFileSync(transcript, row(mode, markers[mode]))
    await until(`watching ${mode} activity`, () =>
      readDb(localDb, (db) => db.prepare('SELECT count(*) n FROM import_denied').get().n === count),
    )
    assert.deepEqual(search(markers[mode]).result, [])
    run(['memory', 'add'], {
      input: remember(messageId, markers.ipcWrite, mode),
      status: 1,
      message: /Operation failed/,
    })
  })
}

const repeat = run([...importArgs, '--path', transcript, '--local'])
assert.equal(repeat.added, 0)
assert.equal(repeat.known, 2)
assert.equal(repeat.excluded, 4)
assert.equal(repeat.attachmentsSkipped, 2)
assert.equal(repeat.errors, 0)
assert.equal(run(['queue', '--project', project, '--local']).pending, 0)
assert.deepEqual(linkedFiles(), linkedBefore)
readDb(linkedDb, (db) => assert.equal(db.prepare('SELECT count(*) n FROM outbox').get().n, 1))

readDb(localDb, (db) => {
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n, 2)
  assert.equal(db.prepare('SELECT count(*) n FROM outbox').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) n FROM import_denied').get().n, 2)
  assert.equal(
    db.prepare('SELECT count(*) n FROM messages_fts WHERE messages_fts MATCH ?').get(allowedText).n,
    1,
  )
  assert.equal(db.prepare('SELECT count(*) n FROM memory_fts WHERE memory_fts MATCH ?').get(memoryText).n, 1)
  for (const table of ['messages_fts', 'memory_fts']) {
    const query = db.prepare(`SELECT count(*) n FROM ${table} WHERE ${table} MATCH ?`)
    for (const marker of Object.values(markers)) assert.equal(query.get(marker).n, 0)
    assert.equal(query.get(linkedText).n, 0)
  }
})
for (const file of [localDb, localDb + '-wal', linkedDb, linkedDb + '-wal', join(home, 'device.json')]) {
  if (existsSync(file)) assertNoMarkers(readFileSync(file, 'utf8'), 'stored profile data')
}
assertNoMarkers(appOutput.join('\n'), 'CLI and daemon outputs')

const traces = traceFiles.map((path) => readFileSync(path, 'utf8')).join('\n')
assert.ok(traces.includes(`sun_path="${socket}"`), 'The traces captured the actual local IPC socket')
assert.match(traces, /bind\(.*AF_UNIX/)
assert.match(traces, /connect\(.*AF_UNIX/)
assert.deepEqual(nonLocalCalls(traces), [], 'Memrova must not attempt nonlocal socket calls in this run')
const unixPaths = [...traces.matchAll(/sun_path="([^"]+)"/g)].map(([, path]) => path)
assert.deepEqual([...new Set(unixPaths)], [socket])
const families = [...new Set(traces.match(/\bAF_[A-Z0-9_]+\b/g) ?? [])].sort().join(', ')
console.log(
  `Traced ${traceFiles.length} Memrova commands, including 3 foreground daemons. ` +
    `Observed socket families ${families}. Zero nonlocal socket calls.`,
)
console.log(
  'Verified 2 indexed messages, 1 local memory, source-linked context and 0 local outbox rows. ' +
    'Paused/private records stayed excluded on replay and the linked cache was unchanged.',
)
