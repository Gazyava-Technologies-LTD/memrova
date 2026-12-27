import { strict as assert } from 'node:assert'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, appendFileSync, copyFileSync, unlinkSync } from 'node:fs'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

import { randomUUID, createHash } from 'node:crypto'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { cache, sink } from '../dist/apps/daemon/cache.js'
import { serve, invoke } from '../dist/apps/daemon/ipc.js'
import { recoveryQueue } from '../dist/apps/daemon/recovery.js'
import { scanProfile } from '../dist/packages/adapters/index.js'
import { register } from '../dist/packages/registration/index.js'
import { action } from '../dist/apps/daemon/actions.js'
import { inspectContext, normalizeRemote, resolveProject } from '../dist/packages/memory/index.js'
import { connect, file } from '../dist/packages/database/index.js'
import { enqueue, sync, queueStatus } from '../dist/packages/sync/index.js'
import { Client } from '../dist/packages/sdk/index.js'
import { checkCodexDiscovery } from './codex-discovery.mjs'

const { HOME, CODEX_HOME, CLAUDE_CONFIG_DIR } = process.env
assert.equal(HOME, '/home/test')
assert.equal(process.execPath, '/tools/node')
assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
const a = join(HOME, 'first'),
  b = join(HOME, 'second')
const exec = promisify(execFile)
const run = async (cli, args, cwd = a, env = {}) => {
  const child = exec(cli, args, { cwd, env: { ...process.env, ...env }, timeout: 24000 })
  child.child.stdin.end()
  return (await child).stdout.trim()
}
for (const dir of [a, b, CODEX_HOME, CLAUDE_CONFIG_DIR]) mkdirSync(dir)
// A real, disposable pair of clones. Network access is disabled.
async function commit(name) {
  await run(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', name],
    a,
  )
}
await run('git', ['init', '-q', '--template=', '-b', 'main'], a)
writeFileSync(join(a, 'format.ts'), 'export const format = "JSONL"\n')
await run('git', ['add', 'format.ts'], a)
await commit('Select export format')
await run('git', ['clone', '-q', '--no-hardlinks', '--template=', a, b], HOME)
for (const dir of [a, b]) {
  await run('git', ['config', 'remote.origin.url', 'https://example.invalid/team/demo.git'], dir)
}
assert.equal(await run('git', ['rev-parse', 'HEAD'], a), await run('git', ['rev-parse', 'HEAD'], b))
assert.equal(await run('claude', ['--version']), '2.1.358 (Claude Code)')
assert.equal(await run('codex', ['--version']), 'codex-cli 0.172.0-alpha.2')
writeFileSync(join(a, 'export.ts'), 'synthetic')
const question = 'Implement export for project Canary27.'
const reply = 'Use JSONL. Rejected full buffering. Unit checks passed. Test empty project.'
function anthropic(res) {
  const usage = { input_tokens: 10, output_tokens: 1 }
  const msg = {
    id: 'msg_fixture',
    type: 'message',
    role: 'assistant',
    content: [],
    model: 'claude-sonnet-4-6',
    stop_reason: null,
    stop_sequence: null,
    usage,
  }
  const events = [
    { type: 'message_start', message: msg },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 16 },
    },
    { type: 'message_stop' },
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of events) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  res.end()
}
const reversePrompt = 'Check the working directory before reviewing the export outline'
let received
const claudeRequests = []
function openai(res, data) {
  received = JSON.parse(data)
  const command =
    received.input.at(-1)?.role === 'user' && received.input.at(-1).content.at(-1)?.text === reversePrompt
  const output = command
    ? {
        id: 'fc_synthetic',
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'pwd' }),
        call_id: 'call_synthetic',
        status: 'completed',
      }
    : {
        id: 'msg_synthetic',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Recorded.', annotations: [] }],
        status: 'completed',
      }
  const events = [
    { type: 'response.created', response: { id: 'resp_synthetic', status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...output, content: [], status: 'in_progress' },
    },
    ...(command
      ? []
      : [
          {
            type: 'response.output_text.delta',
            item_id: output.id,
            output_index: 0,
            content_index: 0,
            delta: 'Recorded.',
          },
        ]),
    { type: 'response.output_item.done', item: output, output_index: 0 },
    {
      type: 'response.completed',
      response: {
        id: 'resp_synthetic',
        status: 'completed',
        output: [output],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of events) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  res.end()
}
const fixture = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const data = Buffer.concat(chunks).toString()

  if (req.url.startsWith('/v1/messages?') || req.url === '/v1/messages') {
    claudeRequests.push(JSON.parse(data))
    return anthropic(res)
  }
  if (req.url === '/v1/responses') return openai(res, data)
  res.writeHead(404).end()
})
fixture.listen(0, '127.0.0.1')
await once(fixture, 'listening')
const url = 'http://127.0.0.1:' + fixture.address().port
const first = cache(join(HOME, 'deviceA'))
const home = join(HOME, 'deviceB')
const second = cache(home)
const storage = join(HOME, 'server')
const stream = 'project:demo'
const password = randomUUID()
await setup(storage, password)
const server = await start({ home: storage }, '127.0.0.1', 0)
// Give only B a second listener on the same live application. Its HTTP
// connection can fail while A and the owner continue to use their endpoint.
const networkB = createServer((req, res) => server.app.routing(req, res))
async function reconnect(port) {
  networkB.listen(port, '127.0.0.1')
  await once(networkB, 'listening')
}
async function disconnect() {
  const closed = once(networkB, 'close')
  networkB.close()
  networkB.closeAllConnections()
  await closed
}
await reconnect(0)
const portB = networkB.address().port
const service = await serve(home, second, { root: b, stream, local: false })
try {
  const anon = new Client(server.url)
  const owner = await anon.login(password)
  await owner.createProject('demo')
  async function device(name, endpoint = server.url) {
    const grant = await anon.claim(name, (await owner.issuePairing()).code)
    return new Client(endpoint, grant.token)
  }
  const writer = await device('First'),
    reader = await device('Second', 'http://127.0.0.1:' + portB)
  for (const [client, root] of [
    [writer, a],
    [reader, b],
  ]) {
    await client.bindProject({
      profile: 'fixture',
      project_id: 'demo',
      root_hash: createHash('sha256').update(root).digest('hex'),
      remote: await run('git', ['config', '--get', 'remote.origin.url'], root),
    })
  }
  const options = {
    root: a,
    profile: 'fixture',
    project: 'demo',
    source: 'claude-code',
    path: CLAUDE_CONFIG_DIR,
  }
  const queue = recoveryQueue(first, { root: a, stream, local: false }, options.profile, sink(first, stream))
  assert.equal(scanProfile(first, options, queue.accept).read, 0)
  const result = await run(
    'claude',
    ['-p', question, '--max-turns', '1', '--model', 'sonnet', '--tools', '', '--output-format', 'json'],
    a,
    { ANTHROPIC_API_KEY: 'synthetic-fixture', ANTHROPIC_BASE_URL: url },
  )
  assert.equal(JSON.parse(result).result, reply)
  const report = scanProfile(first, options, queue.accept)
  assert.equal(report.errors + report.excluded + report.failed, 0)
  assert.equal(report.added, 2)
  assert.equal(report.blocked, 0)
  assert.deepEqual(queue.flush(), { queued: 1, failed: 0, skipped: 0 })
  assert.equal((await sync(first, stream, writer)).applied, 3)
  await sync(second, stream, reader)
  const sources = second.prepare('SELECT id,redacted_text FROM messages ORDER BY seq').all()
  assert.deepEqual(
    sources.map((x) => x.redacted_text),
    [question, reply],
  )
  const config = join(CODEX_HOME, 'config.toml')
  writeFileSync(
    config,
    `model = "gpt-5.4"
model_provider = "local_fixture"
[model_providers.local_fixture]
name = "Synthetic"
base_url = "${url}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[projects."${b}"]
trust_level = "trusted"
`,
  )
  const cli = '/work/dist/apps/cli/index.js'
  const opts = { source: 'codex', root: b, home, profilePath: CODEX_HOME, cli }
  assert.equal((await register('apply', opts)).changed, true)
  const hook = await checkCodexDiscovery(b, process.env)
  assert.equal(hook.sourcePath, join(CODEX_HOME, 'hooks.json'))
  assert.equal(
    hook.command,
    [process.execPath, cli, 'hook', '--home', home, '--root', b].map((x) => "'" + x + "'").join(' '),
  )
  assert.equal(hook.trustStatus, 'untrusted')
  // The untrusted installation must not provide the answer on its own.
  await run('codex', ['exec', '--json', 'продолжай'], b)
  assert(received?.input)
  assert(!JSON.stringify(received.input).includes(question))
  assert.equal(second.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='context_log'").get().n, 0)
  received = undefined
  // Only the exact hook generated here, inside this disposable test profile.
  appendFileSync(
    config,
    `\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(hook.currentHash)}\n`,
  )
  const checked = await checkCodexDiscovery(b, process.env)

  assert.equal(checked.trustStatus, 'trusted')
  const output = await run('codex', ['exec', '--json', 'продолжай'], b)
  assert(output.includes('"type":"turn.completed"'))
  const imported = []
  const saveCodex = sink(second, stream)
  const codexLogs = scanProfile(
    second,
    { source: 'codex', path: CODEX_HOME, root: b, profile: 'codex', project: 'demo', importExisting: true },
    (m) => {
      imported.push(m)
      return saveCodex(m)
    },
  )
  assert.equal(codexLogs.stopped, null)
  assert.equal(codexLogs.failed, 0)
  assert.equal(codexLogs.files, 2)
  assert.equal(codexLogs.added, 4)
  assert(imported.every((m) => m.branch === 'main'))
  assert.deepEqual(
    imported.map((m) => m.redacted_text),
    ['продолжай', 'Recorded.', 'продолжай', 'Recorded.'],
  )
  assert.equal(
    scanProfile(
      second,
      {
        source: 'codex',
        path: CODEX_HOME,
        root: b,
        profile: 'codex',
        project: 'demo',
        importExisting: true,
        rescan: true,
      },
      () => assert.fail('duplicate'),
    ).known,
    4,
  )
  const prompt = received.input.at(-1)
  assert.equal(prompt.role, 'user')
  assert.equal(prompt.content.at(-1).text, 'продолжай')
  const delivery = received.input.find((x) => x.role === 'developer' && JSON.stringify(x).includes(question))
  assert(delivery)
  const logs = second.prepare('SELECT context_id FROM context_log').all()
  assert.equal(logs.length, 1)
  assert.equal(inspectContext(second, logs[0].context_id).delivery, 'sent')
  const inspectHook = async (...ids) =>
    JSON.parse(
      await run(process.execPath, [cli, 'inspect-context', ...ids, '--home', home, '--root', b, '--json'], b),
    ).result
  const receipt = await inspectHook()
  assert.equal(receipt.context_id, logs[0].context_id)
  assert.equal(receipt.origin, 'hook')
  assert.equal(receipt.delivery, 'sent')
  assert(receipt.sent_at && !receipt.acknowledged_at)
  assert(receipt.warnings.includes('automatic_recovery_unverified'))
  assert(receipt.warnings.includes('dirty_files_require_review'))
  assert(!JSON.stringify(receipt).includes(question))
  const input = JSON.stringify(delivery)
  assert(input.includes(receipt.context_id))

  for (const part of [
    question,
    reply,
    'export.ts',
    'automatic_recovery_unverified',
    'missing',
    ...sources.map((x) => x.id),
  ])
    assert(input.includes(part), part)
  assert(input.includes('dirty_files_require_review'))
  await run('git', ['add', 'export.ts'], a)
  await commit('Transfer synthetic change')
  await run('git', ['fetch', '-q', a, 'main'], b)
  await run('git', ['merge', '-q', '--ff-only', 'FETCH_HEAD'], b)
  const updated = (await invoke(home, b, 'context_get', {})).result
  assert(!updated.warnings.includes('dirty_files_require_review'))
  assert(updated.warnings.includes('head_unconfirmed'))
  assert.deepEqual(await inspectHook(), receipt)
  assert.deepEqual(await inspectHook(receipt.context_id), receipt)
  assert.equal((await sync(second, stream, reader)).applied, 4)
  await sync(first, stream, writer)
  await reconcile(writer, reader, owner, sources[0].id)
  await receiveInClaude(writer, reader, imported.slice(0, 2), cli)
  await automaticReturn(owner, writer, reader, cli)
  await verifyScope(writer, reader, sources[0].id)
  const choiceReceipt = await inspectHook()
  assert.notEqual(choiceReceipt.context_id, receipt.context_id)
  assert.equal(choiceReceipt.state, 'choose')
  assert.equal(choiceReceipt.delivery, 'sent')
  assert(choiceReceipt.warnings.includes('ambiguous_task'))
  assert.equal((await register('uninstall', opts)).changed, true)
  console.log(
    'Claude Code wrote the exchange. The untrusted Codex hook sent no context. The trusted hook delivered the two source IDs, missing file and unverified quotes with the single user prompt. Inspector recorded sent.',
  )
} finally {
  if (networkB.listening) await disconnect()
  service.close()
  await server.app.close()
  first.close()
  second.close()
  fixture.close()
}

async function reconcile(writer, reader, owner, source) {
  function decision(entity_id, body, base_rev = null) {
    return {
      entity_id,
      op_id: randomUUID(),
      base_rev,
      type: base_rev ? 'memory.update' : 'memory.create',
      payload: {
        kind: 'decision',
        status: 'unverified',
        branch: 'main',
        body,
        evidence: [{ message_id: source }],
      },
    }
  }
  const report = async (side, dir) =>
    JSON.parse(
      await run(process.execPath, [
        '/work/dist/apps/cli/index.js',
        'sync-report',
        side,
        '--home',
        dir,
        '--project',
        'demo',
        '--json',
      ]),
    )
  let previous = []
  async function compareSaved(values, expectedCode, prior = []) {
    const paths = values.map((value) => {
      const path = join(HOME, randomUUID() + '.json')
      writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
      return path
    })
    let stdout
    try {
      stdout = await run(process.execPath, [
        '/work/dist/apps/cli/index.js',
        'sync-report',
        'compare',
        ...prior,
        ...paths,
        '--json',
      ])
      assert.equal(expectedCode, 0)
    } catch (error) {
      assert.equal(error.code, expectedCode)
      stdout = error.stdout
    }
    const result = JSON.parse(stdout)
    assert.equal(result.clean, expectedCode === 0)
    assert.equal(result.repeat_unchanged, prior.length ? true : null)
    assert(!stdout.includes(values[0].state.sha256))
    return { result, paths }
  }
  async function compareReports(unresolved) {
    const [remote, clientA, clientB] = await Promise.all([
      report('server', storage),
      report('device', join(HOME, 'deviceA')),
      report('device', home),
    ])
    assert.equal(remote.state.unresolved, unresolved)
    for (const local of [clientA, clientB]) {
      assert.deepEqual(local.state, remote.state)
      assert.deepEqual(local.queue, { pending: 0, rejected: 0 })
    }
    const { paths, result } = await compareSaved([remote, clientA, clientB], unresolved ? 5 : 0, previous)
    assert(result.rounds.every((round) => round.states_match && round.unresolved === unresolved))
    if (!unresolved) previous = paths
    return remote.state
  }
  const uploadA = () => sync(first, stream, writer)
  const uploadB = () => sync(second, stream, reader)
  enqueue(first, stream, decision('format', 'Use JSONL'))
  await uploadA()
  await uploadB()
  // A pooled keep-alive connection may observe the peer closing before
  // a fresh connection sees the closed port.
  const connectionFailure = (error) =>
    error instanceof TypeError && ['ECONNREFUSED', 'UND_ERR_SOCKET', 'ECONNRESET'].includes(error.cause?.code)
  await disconnect()
  enqueue(second, stream, decision('format', 'Prefer CSV', 1))
  enqueue(second, stream, decision('b', 'Check empty input'))
  await assert.rejects(uploadB(), connectionFailure)
  assert.equal(queueStatus(second, stream).pending, 2)
  enqueue(first, stream, decision('format', 'Prefer JSONL', 1))
  enqueue(first, stream, decision('a', 'Check invalid input'))
  assert.equal((await uploadA()).pending, 0)
  await assert.rejects(uploadB(), connectionFailure)
  assert.equal(queueStatus(second, stream).pending, 2)
  const whileOffline = await report('device', home)
  assert.equal(whileOffline.queue.pending, 2)
  assert.notEqual(whileOffline.state.sha256, (await report('server', storage)).state.sha256)
  const offlineCheck = await compareSaved(
    [await report('server', storage), await report('device', join(HOME, 'deviceA')), whileOffline],
    5,
  )
  assert.equal(offlineCheck.result.rounds[0].devices[1].pending, 2)
  assert.equal(offlineCheck.result.rounds[0].states_match, false)
  await reconnect(portB)
  assert.equal((await uploadB()).conflicts, 1)
  assert.equal((await uploadA()).conflicts, 1)
  const state = (db) =>
    db.prepare('SELECT * FROM sync_revisions WHERE stream=? ORDER BY server_seq').all(stream)
  const disk = connect(file(storage, 'demo'), false, true).db
  try {
    function compare() {
      const expected = state(disk)
      assert.deepEqual(state(first), expected)
      assert.deepEqual(state(second), expected)
      for (const db of [first, second]) assert.equal(queueStatus(db, stream).pending, 0)
      return expected
    }
    const before = compare()
    const conflictReport = await compareReports(1)
    assert.deepEqual(
      before.filter((x) => x.entity_id === 'format').map((r) => JSON.parse(r.payload).body),
      ['Use JSONL', 'Prefer JSONL', 'Prefer CSV'],
    )
    for (const entity of ['a', 'b']) assert.equal(before.filter((x) => x.entity_id === entity).length, 1)
    const conflict = first.prepare('SELECT * FROM sync_conflicts WHERE resolved_rev IS NULL').get()
    const { payload, base_rev, op_id } = decision('format', 'Confirmed JSONL', 2)
    assert.equal(
      (await owner.resolveConflict(stream, conflict.conflict_id, { payload, op_id, base_rev })).revision,
      4,
    )
    for (const upload of [uploadA, uploadB]) assert.equal((await upload()).conflicts, 0)
    const after = compare()
    const resolved = await compareReports(0)
    assert.notEqual(resolved.sha256, conflictReport.sha256)
    assert.equal(after.length, before.length + 1)
    assert.equal(JSON.parse(after.at(-1).payload).body, 'Confirmed JSONL')
    await uploadA()
    await uploadB()
    assert.deepEqual(compare(), after)
    assert.deepEqual(await compareReports(0), resolved)
    console.log(
      'Git fast-forward cleared the file warning. Two independent decisions and both variants survived a closed TCP listener on the path to B. Owner resolution converged and repeat sync was unchanged.',
    )
  } finally {
    disk.close()
  }
}

async function verifyScope(writer, reader, source) {
  const tree = join(HOME, 'linked'),
    fork = join(HOME, 'fork')
  await run('git', ['worktree', 'add', '-q', '-b', 'topic', tree], b)
  await run('git', ['clone', '-q', '--template=', '--no-hardlinks', b, fork], HOME)
  await run('git', ['remote', 'set-url', 'origin', 'https://example.invalid/another/demo.git'], fork)
  const remote = (dir) => run('git', ['config', '--get', 'remote.origin.url'], dir)
  const bindings = [
    {
      device: 'A',
      profile: 'fixture',
      root: a,
      remote_key: normalizeRemote(await remote(a)),
      project_id: 'demo',
    },
  ]
  async function identify(root) {
    return resolveProject({ root, remotes: [await remote(root)], device: 'B', profile: 'fixture' }, bindings)
  }
  assert.equal((await identify(tree)).project_id, 'demo')
  assert.equal((await identify(fork)).state, 'new')
  const pkg = join(tree, 'packages', 'client')
  mkdirSync(pkg, { recursive: true })
  bindings.push({
    device: 'B',
    profile: 'fixture',
    root: pkg,
    project_id: 'subproject',
    explicit_override: true,
  })
  assert.equal((await identify(pkg)).project_id, 'subproject')
  const scoped = { stream, root: tree, local: false, branch: 'main' }
  assert.equal(action(second, scoped, 'context_get', {}).result.state, 'no-task')
  assert.equal(action(second, scoped, 'search_chats', { query: 'Canary27' }).result.length, 0)
  await run('git', ['switch', '-q', '--detach'], tree)
  assert.throws(() => action(second, scoped, 'context_get', {}), /No current branch/)
  await run('git', ['switch', '-q', '-c', 'another'], b)
  assert.equal((await invoke(home, b, 'context_get', {})).result.state, 'no-task')
  await run('git', ['switch', '-q', 'main'], b)
  for (const name of ['task-alpha', 'task-beta']) {
    const proposal = await invoke(home, b, 'handoff_save', {
      entity_id: name,
      op_id: randomUUID(),
      base_rev: null,
      payload: {
        task_id: name,
        branch: 'main',
        goal: 'Confidential detail for ' + name,
        done: [],
        checks: [],
        pending: [],
        failed_attempts: [],
        dirty_paths: [],
        next: 'Review ' + name,
        sources: [source],
      },
    })
    assert.equal(proposal.result.outcome, 'pending')
  }
  assert.equal((await sync(second, stream, reader)).pending, 0)
  await sync(first, stream, writer)
  const ambiguous = (await invoke(home, b, 'context_get', {})).result
  assert.equal(ambiguous.state, 'choose')
  assert(ambiguous.warnings.includes('ambiguous_task'))
  received = undefined
  await run('codex', ['exec', '--json', 'продолжай'], b)
  const choices = JSON.stringify(received.input)
  assert(
    choices.includes('Ask which task to continue before editing.') &&
      choices.includes('task-alpha') &&
      choices.includes('task-beta'),
  )
  assert(!choices.includes('Confidential detail') && !choices.includes(question))
  const selected = (await invoke(home, b, 'context_get', { task_id: 'task-beta' })).result
  assert.equal(selected.state, 'resume')
  assert(selected.text.includes('Confidential detail for task-beta') && !selected.text.includes('task-alpha'))
  console.log(
    'A linked worktree, detached HEAD, fork, explicit package scope and branch switch stayed isolated. Native Codex received two choices without task details.',
  )
}

// Codex rollouts are archived. No inferred pairing by adjacency. Use an
// explicit handoff referencing one native session for the reverse direction.
async function receiveInClaude(writer, reader, messages, cli) {
  assert.equal(messages[0].conversation_id, messages[1].conversation_id)
  const sources = messages.map((m) => m.id)
  const payload = {
    task_id: 'codex-return',
    branch: 'main',
    goal: 'Review the response from Codex',
    next: 'Check the original Codex turn before editing',
    done: [],
    checks: [],
    pending: [],
    failed_attempts: [],
    dirty_paths: [],
    sources,
  }
  async function checkpoint(done) {
    const saved = await invoke(home, b, 'handoff_save', {
      op_id: randomUUID(),
      entity_id: payload.task_id,
      base_rev: done ? 1 : null,
      payload: done ? { ...payload, lifecycle: 'done' } : payload,
    })
    assert.equal(saved.result.outcome, 'pending')
    assert.equal((await sync(second, stream, reader)).applied, 1)
    await sync(first, stream, writer)
  }
  await checkpoint(false)
  await checkClaudeDelivery(cli, 'explicit', stream, [payload.goal, payload.next, ...sources])
  await checkpoint(true)
}

// Exercise the real foreground collector as well as the independently synchronized cache.
async function watchCodex(cli, path, project, prompt) {
  const localHome = join(HOME, 'local-codex-control')
  const daemon = spawn(
    process.execPath,
    [
      cli,
      'daemon',
      '--local',
      '--home',
      localHome,
      '--root',
      b,
      '--source',
      'codex',
      '--profile',
      project,
      '--path',
      path,
      '--project',
      project,
      '--auto-checkpoint',
      '--json',
    ],
    { cwd: b, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const lines = createInterface({ input: daemon.stdout })
  const exit = once(daemon, 'exit')
  try {
    const [status] = await once(lines, 'line', { signal: AbortSignal.timeout(6000) })
    assert.equal(JSON.parse(status).automatic, true)
    const output = await run('codex', ['exec', '--json', prompt], b, { CODEX_HOME: path })
    const command = output
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((x) => x.type === 'item.completed' && x.item.type === 'command_execution')
    assert.equal(command?.item.exit_code, 0)
    assert.equal(command.item.aggregated_output.trim(), b)
    for (let i = 0; i < 60; i++) {
      const packet = (await invoke(localHome, b, 'context_get', {})).result
      if (packet.state === 'resume') {
        assert(packet.warnings.includes('automatic_recovery_unverified'))
        assert(packet.text.includes(prompt))
        return
      }
      await sleep(100)
    }
    assert.fail('No automatic checkpoint from the live Codex watcher')
  } finally {
    lines.close()
    daemon.kill('SIGTERM')
    assert.deepEqual(await exit, [0, null])
  }
}

async function automaticReturn(owner, writer, reader, cli) {
  const project = 'reverse'
  const stream = 'project:' + project
  await owner.createProject(project)
  const path = join(HOME, 'return-codex')
  mkdirSync(path)
  copyFileSync(join(CODEX_HOME, 'config.toml'), join(path, 'config.toml'))
  const queue = recoveryQueue(
    second,
    { root: b, stream, local: false },
    project,
    sink(second, stream),
    'codex',
  )
  const scan = () =>
    scanProfile(
      second,
      { source: 'codex', path, root: b, profile: project, project, onCodexTurn: queue.codexTurn },
      queue.accept,
    )
  assert.equal(scan().read, 0)
  const prompt = reversePrompt
  const filename = join(b, 'outline.ts')
  writeFileSync(filename, '// synthetic, only on the second device')
  try {
    await watchCodex(cli, path, project, prompt)
    const report = scan()
    assert.equal(report.errors + report.failed + report.blocked, 0)
    assert.equal(report.added, 4)
    assert.deepEqual(queue.flush(), { queued: 1, skipped: 0, failed: 0 })
    assert.equal(scan().read, 0)
    assert.equal(queue.flush().queued, 0)
    assert.equal((await sync(second, stream, reader)).applied, 5)
    await sync(first, stream, writer)
    const messages = first
      .prepare('SELECT id,redacted_text FROM messages WHERE stream=? ORDER BY seq')
      .all(stream)
    assert.equal(messages.length, 4)
    assert.equal(messages[0].redacted_text, prompt)
    assert.equal(messages[1].redacted_text, 'exec_command')
    assert(messages[2].redacted_text.includes(b))
    assert.equal(messages[3].redacted_text, 'Recorded.')
    await checkClaudeDelivery(cli, 'automatic', stream, [
      prompt,
      'Recorded.',
      'automatic_recovery_unverified',
      'dirty_files_require_review',
      'outline.ts',
      'missing',
      ...messages.map((x) => x.id),
    ])
  } finally {
    unlinkSync(filename)
  }
}

async function checkClaudeDelivery(cli, mode, stream, required) {
  const deviceA = join(HOME, 'deviceA-' + mode)
  const profilePath = join(HOME, 'claude-return-' + mode)
  mkdirSync(profilePath)
  const daemon = await serve(deviceA, first, { root: a, stream, local: false })
  const options = { source: 'claude-code', root: a, home: deviceA, profilePath, cli }
  try {
    assert.equal((await register('apply', options)).changed, true)
    claudeRequests.length = 0
    const output = await run(
      'claude',
      ['-p', 'продолжай', '--max-turns', '1', '--model', 'sonnet', '--tools', '', '--output-format', 'json'],
      a,
      {
        CLAUDE_CONFIG_DIR: profilePath,
        ANTHROPIC_API_KEY: 'synthetic-fixture',
        ANTHROPIC_BASE_URL: url,
      },
    )
    assert.equal(JSON.parse(output).result, reply)
    const receipt = JSON.parse(
      await run(process.execPath, [cli, 'inspect-context', '--home', deviceA, '--root', a, '--json'], a),
    ).result
    assert.equal(receipt?.delivery, 'sent')
    assert.equal(receipt.state, 'resume')
    const request = claudeRequests.find((r) => JSON.stringify(r.messages).includes(receipt.context_id))
    assert(request, 'Claude Code must forward the hook packet to the local Messages endpoint')
    const delivered = JSON.stringify(request.messages)
    for (const part of ['продолжай', ...required]) assert(delivered.includes(part), part)
    assert(!delivered.includes(question))
    assert(!delivered.includes(b), 'a tool result must not expose the other checkout path')
    const turns = []
    const report = scanProfile(
      first,
      {
        source: 'claude-code',
        path: profilePath,
        root: a,
        profile: 'return-' + mode,
        project: stream.slice('project:'.length),
        importExisting: true,
      },
      (m) => {
        turns.push(m.redacted_text)
      },
    )
    assert.equal(report.failed + report.blocked, 0)
    assert.deepEqual(turns, ['продолжай', reply])
    assert.equal((await register('uninstall', options)).changed, true)
    console.log(
      'Claude Code received the ' +
        mode +
        ' Codex handoff with every source ID. Reimport excluded injected context.',
    )
  } finally {
    await new Promise((resolve) => daemon.close(resolve))
  }
}
