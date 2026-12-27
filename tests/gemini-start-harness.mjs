import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
const root = '/fixture/project'
const other = '/fixture/other'
const profile = join(process.env.HOME, '.gemini')
const cli = '/fixture/package/bundle/gemini.js'
const recordedInput = '/fixture/hook-input.jsonl'
const hookScript = '/fixture/session-start-hook.mjs'
const marker = 'fixture-session-start-context'
const failureMarker = 'fixture-failed-hook-context'
const reply = 'fixture answer after observing request'
const execute = promisify(execFile)

const requests = []
const server = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    if (req.method !== 'POST' || !req.url?.includes(':streamGenerateContent')) {
      res.writeHead(400).end()
      return
    }
    const calls = readCalls().length
    const parts = body.contents.findLast((turn) => turn.role === 'user').parts
    requests.push({ calls, parts, contents: body.contents, tools: body.tools ?? [] })
    const response = {
      candidates: [{ content: { role: 'model', parts: [{ text: reply }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify(response) + '\n\n')
  } catch {
    res.writeHead(400).end()
  }
})

mkdirSync(join(root, '.gemini'), { recursive: true })
mkdirSync(other)
mkdirSync(profile, { recursive: true })
writeFileSync(
  hookScript,
  `
import { appendFileSync, realpathSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
appendFileSync(${JSON.stringify(recordedInput)}, JSON.stringify({
  input, processCwd: process.cwd(), projectEnv: process.env.GEMINI_PROJECT_DIR,
  sessionEnv: process.env.GEMINI_SESSION_ID,
}) + '\\n')
const mode = process.env.FIXTURE_MODE
if (input.hook_event_name !== 'SessionStart' || !['startup', 'resume'].includes(input.source) ||
    realpathSync(input.cwd) !== ${JSON.stringify(root)}) {
  console.log('{}')
} else if (mode === 'timeout') {
  await setTimeout(3000)
} else {
  const marker = mode === 'stderr-failure' ? ${JSON.stringify(failureMarker)} : ${JSON.stringify(marker)}
  const result = JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'SessionStart',
    additionalContext: '<memrova-context>' + marker + '</memrova-context>',
  } })
  if (mode === 'stderr-failure') {
    console.error(result)
    process.exitCode = 1
  } else console.log(result)
}
`,
)

const globalSettings = {
  security: { auth: { selectedType: 'gemini-api-key' }, folderTrust: { enabled: true } },
  privacy: { usageStatisticsEnabled: false },
}
const projectSettings = join(root, '.gemini', 'settings.json')
const userSettings = join(profile, 'settings.json')
const writeSettings = (path, settings) => writeFileSync(path, JSON.stringify(settings))
function hooks(matchers, mode = 'ok') {
  return {
    SessionStart: matchers.map((matcher) => ({
      matcher,
      hooks: [
        {
          name: 'fixture-session-start',
          type: 'command',
          command: 'exec /tools/node ' + hookScript,
          timeout: mode === 'timeout' ? 1000 : 2500,
          env: { FIXTURE_MODE: mode },
        },
      ],
    })),
  }
}
function readCalls() {
  if (!existsSync(recordedInput)) return []
  return readFileSync(recordedInput, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}
function wrapped(value) {
  return '<hook_context>&lt;memrova-context&gt;' + value + '&lt;/memrova-context&gt;</hook_context>'
}
function assertCall(index, cwd, source) {
  const { input, processCwd, projectEnv, sessionEnv } = readCalls()[index]
  assert.deepEqual(Object.keys(input).sort(), [
    'cwd',
    'hook_event_name',
    'session_id',
    'source',
    'timestamp',
    'transcript_path',
  ])
  assert.equal(input.hook_event_name, 'SessionStart')
  assert.equal(input.cwd, cwd)
  assert.equal(processCwd, cwd)
  assert.equal(projectEnv, cwd)
  assert.equal(input.source, source)
  assert.match(input.session_id, /^[0-9a-f-]{36}$/)
  assert.equal(sessionEnv, input.session_id)
  assert.ok(Number.isFinite(Date.parse(input.timestamp)))
  assert.equal(typeof input.transcript_path, 'string')
  if (input.transcript_path) assert.ok(input.transcript_path.startsWith(profile + '/tmp/'))
  return input
}

writeSettings(userSettings, globalSettings)
writeSettings(projectSettings, { hooks: hooks(['startup', 'resume']) })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const env = {
  ...process.env,
  GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:' + server.address().port,
  GEMINI_API_KEY: 'synthetic-fixture-key',
  NO_COLOR: '1',
}
const run = (prompt, cwd = root, args = []) =>
  execute(
    process.execPath,
    [cli, '-m', 'gemini-2.5-flash', '-p', prompt, '--output-format', 'json', ...args],
    { cwd, env, timeout: 8000 },
  )
async function modelTurn(prompt, { cwd, args } = {}) {
  const before = requests.length
  const { stdout } = await run(prompt, cwd, args)
  const result = JSON.parse(stdout)
  assert.equal(result.response, reply)
  assert.equal(requests.length, before + 1)
  return { request: requests.at(-1), sessionId: result.session_id }
}
async function turn(prompt, { cwd, args, expectedMarker, expectedCalls } = {}) {
  const { request, sessionId } = await modelTurn(prompt, { cwd, args })
  assert.equal(request.calls, expectedCalls)
  const promptParts = request.parts.filter(
    (part) => typeof part.text === 'string' && part.text.includes(prompt),
  )
  assert.deepEqual(
    promptParts.map((part) => part.text),
    [expectedMarker ? wrapped(expectedMarker) + '\n\n' + prompt : prompt],
  )
  assert.equal(
    request.parts.filter((part) => typeof part.text === 'string' && part.text.includes('<hook_context>'))
      .length,
    expectedMarker ? 1 : 0,
  )
  return sessionId
}

const trust = join(profile, 'trustedFolders.json')

function recording(sessionId) {
  const { projects } = JSON.parse(readFileSync(join(profile, 'projects.json'), 'utf8'))
  const chats = join(profile, 'tmp', projects[root], 'chats')
  for (const file of readdirSync(chats).filter((file) => file.endsWith('.jsonl'))) {
    const path = join(chats, file)
    const [header, ...records] = readFileSync(path, 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line))
    if (header.sessionId === sessionId) return { path, records }
  }
  assert.fail('Expected a native Gemini session file')
}

async function checkFixture() {
  await assert.rejects(
    run('untrusted fixture'),
    (error) => error.code === 55 && /not running in a trusted directory/.test(error.stderr),
  )
  assert.equal(readCalls().length, 0)
  assert.equal(requests.length, 0)
  assert.equal(existsSync(trust), false)
  writeSettings(trust, { [root]: 'TRUST_FOLDER', [other]: 'TRUST_FOLDER' })

  const firstPrompt = 'fixture original startup prompt'
  const id = await turn(firstPrompt, { expectedMarker: marker, expectedCalls: 1 })
  const startup = assertCall(0, root, 'startup')
  const projectTrust = JSON.parse(readFileSync(join(profile, 'trusted_hooks.json'), 'utf8'))
  assert.ok(projectTrust[root].includes('fixture-session-start:exec /tools/node ' + hookScript))
  const resumedId = await turn('fixture original resume prompt', {
    args: ['--resume', 'latest'],
    expectedMarker: marker,
    expectedCalls: 2,
  })
  const resumed = assertCall(1, root, 'resume')
  assert.equal(id, startup.session_id)
  assert.equal(id, resumedId)
  assert.equal(id, resumed.session_id)
  const { records } = recording(id)
  const initialMessage = records.find((row) => JSON.stringify(row).includes(firstPrompt))
  assert.equal(initialMessage.type, 'user')
  assert.equal(initialMessage.content[0].text, wrapped(marker) + '\n\n' + firstPrompt)
  const displayed = initialMessage.displayContent ?? initialMessage.content
  assert.ok(JSON.stringify(displayed).includes('<hook_context>'))
  assert.equal(JSON.stringify(initialMessage).includes('<memrova-context>'), false)
  assert.ok(records.some((row) => row.$patch?.removeIds?.includes(initialMessage.id)))

  writeSettings(projectSettings, { hooks: hooks(['startup|resume']) })
  await turn('literal matcher fixture', { expectedCalls: 2 })
  writeSettings(projectSettings, {
    hooks: hooks(['startup']),
    hooksConfig: { disabled: ['fixture-session-start'] },
  })
  await turn('disabled name fixture', { expectedCalls: 2 })
  writeSettings(projectSettings, { hooks: hooks(['startup']), hooksConfig: { enabled: false } })
  await turn('disabled system fixture', { expectedCalls: 2 })

  writeSettings(projectSettings, {})
  writeSettings(userSettings, { ...globalSettings, hooks: hooks(['startup']) })
  await turn('different workspace fixture', { cwd: other, expectedCalls: 3 })
  assertCall(2, other, 'startup')
  await turn('user settings fixture', { expectedMarker: marker, expectedCalls: 4 })
  assertCall(3, root, 'startup')

  writeSettings(userSettings, globalSettings)
  writeSettings(projectSettings, { hooks: hooks(['startup'], 'timeout') })
  await turn('timed out fixture', { expectedCalls: 5 })
  assertCall(4, root, 'startup')
  writeSettings(projectSettings, { hooks: hooks(['startup'], 'stderr-failure') })
  await turn('nonzero stderr JSON fixture', { expectedMarker: failureMarker, expectedCalls: 6 })
  assertCall(5, root, 'startup')
  assert.equal(readCalls().length, 6)
  console.log(
    JSON.stringify({
      version: '0.74.1',
      hookCalls: readCalls().length,
      modelRequests: requests.length,
      startupHasTranscriptPath: !!startup.transcript_path,
      resumeHasTranscriptPath: !!resumed.transcript_path,
      contextMergedWithRecordedUserPrompt: true,
      nonzeroStderrJsonDelivered: true,
    }),
  )
}

async function until(label, probe) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = probe()
    if (result) return result
    await setTimeout(100)
  }
  assert.fail('Timed out waiting for ' + label)
}

async function checkMemrova() {
  const memrova = '/work/dist/apps/cli/index.js'
  const home = '/fixture/memrova'
  const dbPath = join(home, 'local.db')
  const stream = 'project:demo'
  const source = ['--source', 'gemini-cli', '--harness-version', '0.74.1', '--path', profile]
  const common = ['--root', root, '--home', home, '--json']
  const handoffCanary = 'memrovanativehandofffixture'
  const otherSettings = join(other, '.gemini', 'settings.json')
  const invoke = async (...args) => {
    const { stdout } = await execute(process.execPath, [memrova, ...args, ...common], {
      cwd: root,
      timeout: 8000,
    })
    return JSON.parse(stdout)
  }
  const configure = (action) => invoke('integrations', action, ...source, '--startup-hook')
  const inspect = (id) => invoke('inspect-context', id, '--local')
  const replay = (sessionId) =>
    invoke(
      'import',
      '--source',
      'gemini-cli',
      '--path',
      recording(sessionId).path,
      '--project',
      'demo',
      '--profile',
      'test',
      '--consent',
      '--local',
    )
  const { cache } = await import('/work/dist/apps/daemon/cache.js')
  const { searchMessages } = await import('/work/dist/packages/database/messages.js')
  const { applyOwner } = await import('/work/dist/packages/sync/index.js')
  const readDb = (fn) => {
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
    try {
      return fn(db)
    } finally {
      db.close()
    }
  }
  const hits = (query) => readDb((db) => searchMessages(db, query, 20, stream))
  const first = 'test original gemini startupfixtureprompt'
  const second = 'test original gemini resumefixtureprompt'

  const originalSettings = readFileSync(userSettings)
  writeSettings(projectSettings, {})
  mkdirSync(join(other, '.gemini'))
  await execute('/usr/bin/git', ['init', '-q', '--template=', '-b', 'main'], { cwd: root })
  await execute('/usr/bin/git', ['init', '-q', '--template=', '-b', 'main'], { cwd: other })
  const local = cache(home, true)
  try {
    const sourceId = 'a'.repeat(64)
    assert.equal(
      applyOwner(local, stream, {
        type: 'message.put',
        op_id: 'start-fixture-source',
        entity_id: sourceId,
        base_rev: null,
        payload: {
          id: sourceId,
          conversation_id: sourceId,
          native_id: sourceId,
          native_key: sourceId,
          source: 'fixture',
          profile: 'fixture',
          seq: 1,
          role: 'user',
          kind: 'text',
          occurred_at: new Date().toISOString(),
          redacted_text: 'Fixture handoff source evidence',
          origin_type: 'export',
          branch: 'main',
        },
      }).outcome,
      'applied',
    )
    assert.equal(
      applyOwner(local, stream, {
        type: 'handoff.save',
        op_id: 'start-fixture-handoff',
        entity_id: 'task',
        base_rev: null,
        payload: {
          task_id: 'task',
          branch: 'main',
          goal: handoffCanary,
          next: 'Check the fixture',
          done: [],
          checks: [],
          pending: [],
          failed_attempts: [],
          dirty_paths: [],
          sources: [sourceId],
        },
      }).outcome,
      'applied',
    )
  } finally {
    local.close()
  }
  const applied = await configure('apply')
  assert.equal(applied.changed, true)
  assert.ok(applied.changes.some((change) => change.feature === 'hook' && change.status === 'add'))
  assert.equal((await configure('apply')).changed, false)
  assert.equal((await configure('verify')).verified, true)
  assert.equal(existsSync(trust), false)
  writeSettings(trust, { [root]: 'TRUST_FOLDER', [other]: 'TRUST_FOLDER' })
  const workspace = readFileSync(projectSettings)
  writeSettings(projectSettings, { ...JSON.parse(workspace), mcp: { excluded: ['memrova'] } })
  writeSettings(otherSettings, { mcp: { excluded: ['memrova'] } })

  const daemon = spawn(
    process.execPath,
    [
      memrova,
      'daemon',
      ...source,
      ...common,
      '--project',
      'demo',
      '--profile',
      'test',
      '--branch',
      'main',
      '--local',
    ],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const ended = once(daemon, 'close')
  let stdout = '',
    stderr = ''
  daemon.stdout.setEncoding('utf8').on('data', (text) => {
    stdout += text
  })
  daemon.stderr.setEncoding('utf8').on('data', (text) => {
    stderr += text
  })
  try {
    const state = await until('the Local Only daemon', () => {
      assert.equal(daemon.exitCode, null, stderr)
      const newline = stdout.indexOf('\n')
      return newline >= 0 ? JSON.parse(stdout.slice(0, newline)) : undefined
    })
    assert.equal(state.local, true)
    assert.equal(state.stream, stream)
    assert.equal(state.collecting, true)
    async function delivered(prompt, args) {
      const { request, sessionId } = await modelTurn(prompt, { args })
      assert.equal(JSON.stringify(request.tools).includes('memrova'), false)
      const text = request.parts.find(
        (part) => typeof part.text === 'string' && part.text.includes(prompt),
      ).text
      assert.ok(text.endsWith('</hook_context>\n\n' + prompt))
      assert.ok(text.includes(handoffCanary))
      const contextId = text.match(/&lt;memrova-context id="([0-9a-f-]{36})"&gt;/)?.[1]
      assert.ok(contextId)
      const receipt = await inspect(contextId)
      assert.equal(receipt.result.context_id, contextId)
      assert.equal(receipt.result.origin, 'hook')
      assert.equal(receipt.result.delivery, 'sent')
      assert.ok(receipt.result.included.some((entry) => entry.entity_id === 'task'))
      await until('the original Gemini prompt in FTS', () => hits(prompt).length === 1)
      assert.equal(hits(prompt)[0].redacted_text, prompt)
      return { contextId, sessionId }
    }
    const initial = await delivered(first)
    await until('first public Gemini reply', () => hits(reply).length === 1)
    const startupMessage = recording(initial.sessionId).records.find(
      (row) => row.type === 'user' && JSON.stringify(row.content).includes(first),
    )
    assert.ok(startupMessage)
    const firstReplay = await replay(initial.sessionId)
    assert.equal(firstReplay.added, 0)
    assert.equal(firstReplay.updated, 0)
    assert.equal(firstReplay.known, 2)

    const resumed = await delivered(second, ['--resume', 'latest'])
    assert.equal(initial.sessionId, resumed.sessionId)
    assert.notEqual(initial.contextId, resumed.contextId)
    const foreign = 'gemini foreign workspacefixtureprompt'
    const { request } = await modelTurn(foreign, { cwd: other })
    assert.ok(request.parts.some((part) => part.text === foreign))
    assert.equal(JSON.stringify(request.contents).includes('<hook_context>'), false)
    assert.equal(JSON.stringify(request.contents).includes(handoffCanary), false)
    assert.equal(JSON.stringify(request.tools).includes('memrova'), false)
    await until('both public Gemini replies', () => hits(reply).length === 2)
    await setTimeout(1700)
    assert.ok(
      recording(initial.sessionId).records.some((row) => row.$patch?.removeIds?.includes(startupMessage.id)),
    )
    const imported = await replay(initial.sessionId)
    assert.equal(imported.added, 0)
    assert.equal(imported.updated, 0)
    assert.equal(imported.known, 3)
    assert.equal(hits(first).length, 1)
    const startupNativeKey = createHash('sha256')
      .update(JSON.stringify([startupMessage.id]))
      .digest('hex')
    assert.equal(JSON.parse(hits(first)[0].payload).native_key, startupNativeKey)
    assert.equal(hits(second).length, 1)
    assert.equal(hits(foreign).length, 0)
    assert.equal(hits(handoffCanary).length, 0)
    const messages = readDb((db) => db.prepare('SELECT redacted_text,payload FROM messages').all())
    assert.equal(JSON.stringify(messages).includes(handoffCanary), false)
    assert.equal(JSON.stringify(messages).includes('memrova-context'), false)
    assert.equal(JSON.stringify(messages).includes('<hook_context>'), false)
    assert.equal(
      readDb((db) => db.prepare('SELECT count(*) n FROM outbox').get().n),
      0,
    )
  } finally {
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill('SIGTERM')
    const [exitCode, signal] = await ended
    assert.equal(signal, null, stderr)
    assert.equal(exitCode, 0, stderr)
    writeFileSync(projectSettings, workspace)
    assert.equal((await configure('uninstall')).changed, true)
    assert.deepEqual(readFileSync(userSettings), originalSettings)
  }
  console.log(
    'Memrova startup and resume context reached the loopback model. Four public rows were collected and replay added zero.',
  )
}

try {
  assert.equal(
    (await execute(process.execPath, [cli, '--version'], { cwd: root, env })).stdout.trim(),
    '0.74.1',
  )
  if (process.argv[2] === '--memrova') await checkMemrova()
  else await checkFixture()
} finally {
  server.close()
}
