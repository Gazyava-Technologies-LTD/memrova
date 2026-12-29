import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { cache, sink } from '../apps/daemon/cache.js'
import { recoveryQueue } from '../apps/daemon/recovery.js'
import { scanLog } from '../packages/adapters/index.js'
import { getHandoffs } from '../packages/memory/index.js'
import { deleteEntity } from '../packages/sync/index.js'

const stream = 'project:demo'
const profile = 'codex-fixture'
const branch = 'main'
const clean: (() => void)[] = []
afterEach(() => {
  for (const release of clean.splice(0)) release()
})
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'memrova-codex-turn-'))
  const root = join(base, 'repo')
  mkdirSync(root)
  const home = join(base, 'cache')
  const path = join(base, 'synthetic.jsonl')
  let db = cache(home, true)
  const open = () =>
    recoveryQueue(db, { root, stream, local: true, branch }, profile, sink(db, stream, true), 'codex')
  let queue = open()
  clean.push(() => {
    db.close()
    rmSync(base, { force: true, recursive: true })
  })
  const prompt = 'Plan the export'
  const answer = 'Recorded the outline.'
  const turn = { turn_id: 't1', root_turn_id: 't1' }
  const timestamp = new Date().toISOString()
  const line = (type: string, payload: object) => JSON.stringify({ timestamp, type, payload }) + '\n'
  const event = (type: string, fields: object = {}) => line('event_msg', { type, ...fields })
  const meta = line('session_meta', {
    id: 'thread',
    cli_version: '0.172.0-alpha.2',
    cwd: root,
    git: { branch },
    source: 'exec',
    thread_source: 'user',
  })
  const start = event('task_started', {
    ...turn,
    turn_attribution: { ...turn, turn_trigger: 'exec', parent_turn_id: null, initiating_agent_path: null },
  })
  const context = line('turn_context', { ...turn, cwd: root, model: 'fixture' })
  const user = line('response_item', {
    type: 'message',
    internal_chat_message_metadata_passthrough: { turn_id: 't1' },
    role: 'user',
    id: 'msg_user',
    content: [{ type: 'input_text', text: prompt }],
  })
  const userItem = event('item_completed', {
    thread_id: 'thread',
    turn_id: 't1',
    item: { type: 'UserMessage', id: 'native_user', content: [{ type: 'text', text: prompt }] },
  })
  const agentItem = event('item_completed', {
    thread_id: 'thread',
    turn_id: 't1',
    item: { type: 'AgentMessage', id: 'msg_reply', content: [{ type: 'Text', text: answer }] },
  })
  const response = line('response_item', {
    type: 'message',
    internal_chat_message_metadata_passthrough: { turn_id: 't1' },
    role: 'assistant',
    id: 'msg_reply',
    status: 'completed',
    content: [{ type: 'output_text', text: answer }],
  })
  const done = event('task_complete', { ...turn, last_agent_message: answer })
  const body = meta + start + context + user + userItem + agentItem + response + done
  const collect = (extra = {}) =>
    scanLog(
      db,
      {
        source: 'codex',
        path,
        root,
        profile,
        project: 'demo',
        importExisting: true,
        onCodexTurn: queue.codexTurn,
        ...extra,
      },
      queue.accept,
    )
  return {
    path,
    line,
    meta,
    start,
    context,
    user,
    userItem,
    agentItem,
    response,
    done,
    body,
    collect,
    flush: () => queue.flush(),
    logs: () => getHandoffs(db, stream, { branch }),
    restart: () => {
      db.close()
      db = cache(home, true)
      queue = open()
    },
    db: () => db,
  }
}

it('waits for the native turn boundary through partial writes and restart, then checkpoints exactly once', () => {
  const f = fixture()
  writeFileSync(f.path, f.meta + f.start + f.context + f.user)
  expect(f.collect().added).toBe(1)
  f.restart()
  appendFileSync(f.path, f.userItem + f.agentItem + f.response + f.done.slice(0, -2))
  expect(f.collect().stopped).toBe('partial_line')
  expect(f.flush().queued).toBe(0)
  f.restart()
  appendFileSync(f.path, f.done.slice(-2))
  f.collect()
  f.restart()
  expect(f.flush().queued).toBe(1)
  const [entry] = f.logs()
  expect(entry.payload).toMatchObject({
    goal: 'Plan the export',
    done: ['Recorded the outline.'],
    checks: [],
  })
  expect(entry.payload.sources).toHaveLength(2)
  expect(f.collect({ rescan: true }).known).toBe(2)
  expect(f.flush().queued).toBe(0)
  deleteEntity(f.db(), stream, entry.payload.sources[0])
  expect(f.logs()).toHaveLength(0)
})

it.each([
  'version',
  'mismatched-id',
  'redaction',
  'missing-id',
  'child',
  'context',
  'question',
  'reply',
  'error',
  'foreign',
  'missing',
  'partial',
  'private',
  'tool',
  'abort',
  'duplicate',
  'turn',
  'stale',
  'internal',
  'unpaired',
  'origin',
  'edited',
] as const)('rejects uncertain Codex turns (%s)', (reason) => {
  const f = fixture()
  let text = f.body
  if (reason === 'mismatched-id') text = text.replace(f.user, f.user.replace('t1', 't2'))
  if (reason === 'missing-id') text = text.replace(f.response, f.response.replace('turn_id', 'missing_id'))
  if (reason === 'redaction') text = text.replaceAll('Plan the export', 'password=synthetic')
  if (reason === 'version') text = text.replace('0.172.0-alpha.2', 'untested')
  if (reason === 'child') text = text.replace('"parent_turn_id":null', '"parent_turn_id":"parent"')
  if (reason === 'context') text = text.replace(f.context, f.context.replaceAll('t1', 't2'))
  if (reason === 'question') text = text.replace(f.userItem, f.userItem.replace('Plan', 'Other'))
  if (reason === 'reply') text = text.replace(f.agentItem, f.agentItem.replace('msg_reply', 'other'))
  if (reason === 'error') text = text.replace('"last_agent_message"', '"error":{},"last_agent_message"')
  if (reason === 'foreign') text = text.replace(f.agentItem, f.agentItem.replace(':"thread"', ':"foreign"'))
  if (reason === 'missing') text = text.replace(f.userItem, '')
  if (reason === 'partial') text = text.replace(f.done, '')
  if (reason === 'tool') text = text.replace(f.agentItem, f.agentItem.replace('AgentMessage', 'ToolCall'))
  if (reason === 'abort') text = text.replace(f.done, f.done.replace('task_complete', 'turn_aborted'))
  if (reason === 'duplicate') text = text.replace(f.user, f.user + f.user)
  if (reason === 'turn') text = text.replace(f.done, f.done.replaceAll('t1', 't2'))
  if (reason === 'stale')
    text = text.replace(/"timestamp":"[^"]+"/g, '"timestamp":"2020-01-01T00:00:00.000Z"')
  if (reason === 'internal')
    text = text.replace(f.response, f.response.replace('"status"', '"origin":"internal","status"'))
  if (reason === 'unpaired') text = text.replace(f.start, '')
  if (reason === 'origin') text = text.replace(':"exec"', ':"subagent"')
  if (reason === 'private') {
    writeFileSync(f.path, text.slice(0, -f.done.length))
    f.collect()
    appendFileSync(f.path, f.done.slice(0, -1))
    f.collect({ privateMode: true })
    appendFileSync(f.path, '\n')
  } else writeFileSync(f.path, text)
  expect(f.collect().errors).toBe(0)
  if (reason === 'edited')
    f.db().exec(
      "UPDATE messages SET payload=json_set(payload,'$.redacted_text','Different prompt') WHERE payload->>'role'='user'",
    )
  expect(f.flush().queued).toBe(0)
  expect(f.logs()).toEqual([])
})

it('persists no plaintext in the handoff queue or the partial-turn cursor', () => {
  const f = fixture()
  writeFileSync(f.path, f.meta + f.start + f.context + f.user + f.userItem + f.agentItem)
  f.collect()
  const cursor = f.db().prepare('SELECT data FROM import_codex_turns').get()
  expect(cursor?.data).toBeTruthy()
  appendFileSync(f.path, f.response + f.done)
  f.collect()
  const queued = f.db().prepare('SELECT message FROM recovery_queue').get()
  expect(queued?.message).toBeTruthy()
  expect(JSON.stringify([cursor, queued])).not.toMatch(
    /Plan the export|Recorded the outline|memrova-codex-turn|msg_reply|thread/,
  )
  expect(f.db().prepare('SELECT data FROM import_codex_turns').get()).toBeUndefined()
})

it('rolls back both primary messages and tracking state if the recovery queue write fails', () => {
  const f = fixture()
  writeFileSync(f.path, f.body)
  f.db().exec(
    "CREATE TRIGGER broken BEFORE INSERT ON recovery_queue BEGIN SELECT RAISE(ABORT, 'fixture'); END",
  )
  expect(() => f.collect()).toThrow('fixture')
  for (const name of ['messages', 'import_offsets', 'import_codex_turns', 'recovery_queue'])
    expect(
      f
        .db()
        .prepare('SELECT 1 FROM ' + name)
        .get(),
    ).toBeUndefined()
  f.db().exec('DROP TRIGGER broken')
  f.restart()
  expect(f.collect().added).toBe(2)
  expect(f.flush().queued).toBe(1)
})

it.each(['prefix', 'late', 'foreign', 'user'] as const)(
  'allows only the native developer tool inventory before the turn context (%s)',
  (kind) => {
    const f = fixture()
    const inventory = f.line('response_item', {
      type: 'additional_tools',
      role: kind === 'user' ? 'user' : 'developer',
      id: 'list',
      tools: [{ name: 'PRIVATE_TOOL_INVENTORY' }],
      ...(kind === 'foreign' ? { internal_chat_message_metadata_passthrough: { turn_id: 'other' } } : {}),
    })
    const at = kind === 'late' ? f.userItem : f.start
    writeFileSync(f.path, f.body.replace(at, at + inventory))
    expect(f.collect().added).toBe(2)
    expect(f.flush().queued).toBe(kind === 'prefix' ? 1 : 0)
    expect(JSON.stringify(f.db().prepare('SELECT * FROM messages').all())).not.toContain(
      'PRIVATE_TOOL_INVENTORY',
    )
  },
)

it.each([
  'ok',
  'wrong-call',
  'unfinished',
  'other-turn',
  'changed-output',
  'incomplete',
  'private',
  'tool-before-question',
  'late-output',
] as const)('checks the complete command chain before recovery (%s)', (reason) => {
  const f = fixture()
  const metadata = { internal_chat_message_metadata_passthrough: { turn_id: 't1' } }
  const { line } = f
  const call = line('response_item', {
    type: 'function_call',
    name: 'exec_command',
    id: 'fc_test',
    status: 'completed',
    call_id: 'cmd1',
    arguments: '{}',
    ...metadata,
  })
  const finished = line('event_msg', {
    type: 'item_completed',
    thread_id: 'thread',
    turn_id: 't1',
    item: {
      type: 'CommandExecution',
      id: 'cmd1',
      status: reason === 'unfinished' ? 'in_progress' : 'completed',
      exit_code: 0,
    },
  })
  const output = line('response_item', {
    type: 'function_call_output',
    id: 'out_test',
    call_id: reason === 'wrong-call' ? 'cmd2' : 'cmd1',
    output: 'Synthetic path',
    ...metadata,
  })
  const resultLine =
    reason === 'late-output'
      ? JSON.stringify({ ...JSON.parse(output), timestamp: '2100-01-01T00:00:00.000Z' }) + '\n'
      : reason === 'incomplete'
        ? ''
        : reason === 'other-turn'
          ? output.replace('t1', 't2')
          : output
  const prefix = f.meta + f.start + f.context + (reason === 'tool-before-question' ? '' : f.user + f.userItem)
  writeFileSync(f.path, prefix + call)
  f.collect()
  f.restart()
  appendFileSync(f.path, finished)
  f.collect({ paused: reason === 'private' })
  appendFileSync(
    f.path,
    resultLine +
      (reason === 'tool-before-question' ? f.user + f.userItem : '') +
      f.agentItem +
      f.response +
      f.done,
  )
  f.collect()
  if (reason === 'changed-output')
    f.db().exec(
      "UPDATE messages SET payload=json_set(payload,'$.redacted_text','different') WHERE payload->>'role'='tool'",
    )
  expect(f.flush().queued).toBe(reason === 'ok' ? 1 : 0)
  if (reason === 'ok') {
    const [entry] = f.logs()
    expect(entry.payload.sources).toHaveLength(4)
    expect(entry.payload.checks).toEqual([])
    expect(JSON.stringify(entry.payload)).not.toContain('Synthetic path')
    deleteEntity(f.db(), stream, entry.payload.sources[2])
    expect(f.logs()).toHaveLength(0)
  }
})

it.each([
  'ok',
  'wrong-outer-id',
  'wrong-comment',
  'wrong-phase',
  'foreign-event',
  'failed-execution',
  'no-completion',
  'no-result',
  'unrelated-call',
  'changed-result',
  'private-result',
  'duplicate-output',
  'ambiguous-execution',
  'commentary-only',
  'altered-tool',
] as const)('uses the outer custom exec pair without attributing a nested command ID (%s)', (kind) => {
  const f = fixture()
  const metadata = { internal_chat_message_metadata_passthrough: { turn_id: 't1' } }
  const note = f.agentItem
    .replace('msg_reply', 'progress')
    .replace('"content"', '"phase":"commentary","content"')
  const echoed = f.response
    .replace('msg_reply', 'progress')
    .replace('"content"', '"phase":"commentary","content"')
  const call = f.line('response_item', {
    type: 'custom_tool_call',
    name: kind === 'unrelated-call' ? 'unknown' : 'exec',
    status: 'completed',
    id: 'tool-a',
    call_id: 'outer',
    input: 'text(await tools.exec_command({ cmd: "test-command" }))',
    ...metadata,
  })
  const completed = f.line('event_msg', {
    type: 'item_completed',
    thread_id: kind === 'foreign-event' ? 'foreign' : 'thread',
    turn_id: 't1',
    item: {
      type: 'CommandExecution',
      id: 'child',
      status: 'completed',
      exit_code: kind === 'failed-execution' ? 1 : 0,
      cwd: '/external-runner',
      source: 'unified_exec_startup',
      aggregated_output: 'INNER-SHOULD-NOT-BE-IMPORTED',
    },
  })
  const output = f.line('response_item', {
    type: 'custom_tool_call_output',
    id: 'tool-b',
    call_id: kind === 'wrong-outer-id' ? 'child' : 'outer',
    output: [
      { type: 'input_text', text: 'Script completed' },
      { type: 'input_text', text: 'Example result' },
    ],
    ...metadata,
  })
  writeFileSync(
    f.path,
    f.meta +
      f.start +
      f.context +
      f.user +
      f.userItem +
      note +
      (kind === 'wrong-comment'
        ? echoed.replace('outline', 'other')
        : kind === 'wrong-phase'
          ? echoed.replace('commentary', 'final_answer')
          : echoed) +
      call,
  )
  f.collect()
  f.restart()
  if (kind !== 'no-completion') appendFileSync(f.path, completed)
  if (kind === 'ambiguous-execution') appendFileSync(f.path, completed)
  if (kind !== 'no-result') appendFileSync(f.path, output)
  if (kind === 'duplicate-output') appendFileSync(f.path, output)
  f.collect({ paused: kind === 'private-result' })
  f.restart()
  const finalPhase = kind === 'commentary-only' ? 'commentary' : 'final_answer'
  const final = (line: string) => line.replace('"content"', '"phase":"' + finalPhase + '","content"')
  appendFileSync(f.path, final(f.agentItem) + final(f.response) + f.done)
  f.collect()
  if (kind === 'changed-result' || kind === 'altered-tool')
    f.db()
      .prepare(
        "UPDATE messages SET payload=json_set(payload,'$.redacted_text','different') WHERE payload->>'kind'=?",
      )
      .run(kind === 'changed-result' ? 'tool_result' : 'tool_call')
  expect(f.flush().queued).toBe(kind === 'ok' ? 1 : 0)
  expect(JSON.stringify(f.db().prepare('SELECT payload FROM messages').all())).not.toContain(
    'INNER-SHOULD-NOT-BE-IMPORTED',
  )
  if (kind === 'ok') {
    const [entry] = f.logs()
    expect(entry.payload.sources).toHaveLength(4)
    expect(entry.payload.checks).toEqual([])
    expect(JSON.stringify(entry.payload)).not.toContain('Example result')
    expect(f.collect({ rescan: true }).known).toBeGreaterThan(0)
    expect(f.flush().queued).toBe(0)
  }
})
