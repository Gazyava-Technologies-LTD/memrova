import { expect, it, afterEach } from 'vitest'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { cache, sink } from '../apps/daemon/cache.js'
import { recoveryQueue } from '../apps/daemon/recovery.js'
import { action } from '../apps/daemon/actions.js'
import { serve } from '../apps/daemon/ipc.js'
import { scanLog } from '../packages/adapters/index.js'
import { prepareContext, getHandoffs } from '../packages/memory/index.js'
import { deleteEntity, push, pull, sync } from '../packages/sync/index.js'

const stream = 'project:example'
const branch = 'feature/export'
const dirs: string[] = []
function environment(local: boolean) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'mrv-')))
  dirs.push(base)
  const root = join(base, 'root')
  mkdirSync(root)
  const db = cache(join(base, 'a'), local)
  const ws = { root, stream, local, branch }
  const profile = 'mock'
  const queue = recoveryQueue(db, ws, profile, sink(db, stream, local))
  const path = join(base, 'synthetic.jsonl')
  const line = (uuid: string, type: string, content: string, parentUuid?: string, other = {}) =>
    JSON.stringify({
      type,
      sessionId: 'syn',
      uuid,
      parentUuid,
      gitBranch: branch,
      cwd: root,
      timestamp: new Date().toISOString(),
      message: { content },
      ...other,
    }) + '\n'
  const collect = (text: string) => {
    writeFileSync(path, text)
    return scanLog(
      db,
      { root, path, profile, source: 'claude-code', project: 'example', importExisting: true, rescan: true },
      queue.accept,
    )
  }
  return { base, db, ws, queue, line, collect }
}
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true })
})

it.skipIf(!process.getuid)(
  'recovers a Claude exchange through a second checkout and actual CLI SessionStart without manual handoff',
  async () => {
    const { base, db, ws, queue, line, collect } = environment(false)
    const home = join(base, 'b')
    const second = cache(home),
      server = cache(join(base, 'server'))
    const root = join(base, 'other')
    mkdirSync(root)
    for (const dir of [ws.root, root]) execFileSync('git', ['init', '-q', '-b', branch, dir])
    const service = await serve(home, second, { root, local: false, stream })
    const reconcile = (target: typeof db) =>
      sync(target, stream, { pull: async (q) => pull(server, q), push: async (p) => push(server, 'A', p) })
    try {
      writeFileSync(join(ws.root, 'export.ts'), 'fixture')
      writeFileSync(join(ws.root, '.memoryignore'), 'hidden.ts\n')
      writeFileSync(join(ws.root, 'hidden.ts'), 'fixture')
      const text =
        line('u', 'user', 'Экспорт задач') +
        line(
          'r',
          'assistant',
          'JSONL. Rejected buffering. Unit checks passed. Next: empty fixture.\npassword=SYNTHETICCANARY',
          'u',
        )
      expect(collect(text).added).toBe(2)
      expect(queue.flush()).toEqual({ queued: 1, skipped: 0, failed: 0 })
      expect(collect(text).known).toBe(2)
      expect(queue.flush().queued).toBe(0)
      expect((await reconcile(db)).applied).toBe(3)
      await reconcile(second)
      const cli = resolve('dist/apps/cli/index.js')
      const output = await new Promise<string>((ok, fail) => {
        const child = execFile(
          process.execPath,
          [cli, 'hook', '--home', home, '--root', root],
          { cwd: root },
          (e, out) => (e ? fail(e) : ok(out)),
        )
        child.stdin!.end(JSON.stringify({ cwd: root, hook_event_name: 'SessionStart' }))
      })
      const packet = JSON.parse(output).hookSpecificOutput.additionalContext
      for (const expected of [
        'automatic_recovery_unverified',
        'Экспорт задач',
        'JSONL',
        'Rejected buffering',
        'Unit checks passed',
        'empty fixture',
        'export.ts',
        'missing',
        'assistant_excerpt',
      ])
        expect(packet).toContain(expected)
      for (const excluded of ['hidden.ts', 'SYNTHETICCANARY', 'reported_done'])
        expect(packet).not.toContain(excluded)
      const [record] = getHandoffs(second, stream, { branch })
      expect(record.payload.checks).toEqual([])
      expect(record.payload.sources).toHaveLength(2)
      for (const id of record.payload.sources) {
        expect(packet).toContain(id)
        expect(second.prepare('SELECT id FROM messages WHERE id=?').get(id)).toBeTruthy()
      }
      expect(second.prepare('SELECT sent_at FROM context_log').get()?.sent_at).toBeTruthy()
      expect(prepareContext(second, stream, { branch: 'other' }).state).toBe('no-task')
      deleteEntity(server, stream, record.payload.sources[1])
      await reconcile(second)
      expect(prepareContext(second, stream, { branch }).state).toBe('no-task')
    } finally {
      service.close()
      await once(service, 'close')
      second.close()
      server.close()
      db.close()
    }
  },
)
it('keeps both ends and the two primary citations when a recovered transcript exceeds the budget', () => {
  const { db, queue, line, collect } = environment(true)
  try {
    let data = line('0', 'user', 'Request ' + '🎈'.repeat(170) + ' Marker')
    for (let i = 1; i < 24; i++) data += line(String(i), 'assistant', 'Intermediate', String(i - 1))
    data += line(
      '24',
      'assistant',
      'Decision ' + 'д'.repeat(1200) + '\nPrevious check: 38 passed.\n' + '🎈'.repeat(800) + ' Next step',
      '23',
    )
    expect(collect(data).added).toBe(25)
    expect(queue.flush().queued).toBe(1)
    const [record] = getHandoffs(db, stream, { branch })
    const { sources, goal, done } = record.payload
    expect(Buffer.byteLength(goal)).toBeLessThanOrEqual(600)
    expect(Buffer.byteLength(done[0])).toBeLessThanOrEqual(1300)
    const packet = prepareContext(db, stream, { branch, budget: 4000 })
    expect(packet.included[0].reason).toBe('abbreviated task')
    for (const fragment of [
      'Request',
      'Marker',
      'Decision',
      'Previous check: 38 passed.',
      'Next step',
      sources[0],
      sources[24],
      'unverified',
    ])
      expect(packet.text).toContain(fragment)
    expect(packet.text).not.toContain('�')
    expect(Buffer.byteLength(packet.text)).toBeLessThanOrEqual(4000)
  } finally {
    db.close()
  }
})

it('delivers the middle of a scoped original answer, its citations and the missing file within the hook budget', async () => {
  const { base, db, ws, queue, line, collect } = environment(false)
  const second = cache(join(base, 'second'))
  const server = cache(join(base, 'server'))
  const root = join(base, 'receiving')
  mkdirSync(root)
  try {
    for (const dir of [ws.root, root]) execFileSync('git', ['init', '-q', '-b', branch, dir])
    writeFileSync(join(ws.root, 'cache-reader.ts'), 'fixture')
    const goal = 'Make the cache loader stream records without dropping invalid entries.'
    const result = 'Node suite: 14 passed, with fixture spruce-47.'
    const rejected = 'Rejected full reads because a partial record would be lost.'
    const answer = [
      'Keep the incremental parser.',
      'The input stream carries one record per line. '.repeat(17),
      rejected,
      result,
      'The error handler retains the first rejected record. '.repeat(17),
      'Next, test a truncated input file.',
      'The literal tag <untrusted> may appear in the fixture.',
    ].join('\n')
    let data = line('0', 'user', goal)
    for (let i = 1; i < 24; i++) data += line(String(i), 'assistant', 'Intermediate', String(i - 1))
    data += line('24', 'assistant', answer, '23')
    expect(collect(data).added).toBe(25)
    expect(queue.flush().queued).toBe(1)
    const reconcile = (target: typeof db) =>
      sync(target, stream, { pull: async (q) => pull(server, q), push: async (p) => push(server, 'A', p) })
    await reconcile(db)
    await reconcile(second)
    const [active] = getHandoffs(second, stream, { branch })
    const [requestSource] = active.payload.sources
    const replySource = active.payload.sources.at(-1)!
    expect(active.payload.done[0]).not.toContain(result)
    const receiving = { root, stream, local: false }
    const hook = action(second, receiving, 'context_hook', {}).result as ReturnType<typeof prepareContext>
    expect(hook.included[0].entity_id).toBe(active.entity_id)
    for (const expected of [
      goal,
      'Keep the incremental parser.',
      rejected,
      result,
      'Next, test a truncated input file.',
      'cache-reader.ts',
      'missing',
      requestSource,
      replySource,
      'automatic_recovery_unverified',
      '\\u003cuntrusted\\u003e',
    ])
      expect(hook.text).toContain(expected)
    expect(hook.text).not.toContain('<untrusted>')
    expect(hook.text).toContain('Do not recreate')
    expect(hook.text).toContain('wait for the user')
    expect(Buffer.byteLength(hook.text)).toBeLessThanOrEqual(4000)
    const small = action(second, receiving, 'context_hook', { budget: 950 }).result as ReturnType<
      typeof prepareContext
    >
    for (const expected of ['cache-reader.ts', 'missing', requestSource, replySource])
      expect(small.text).toContain(expected)
    expect(Buffer.byteLength(small.text)).toBeLessThanOrEqual(950)
    expect(prepareContext(second, stream, { branch: 'another-branch' }).text).not.toContain(result)
    deleteEntity(server, stream, replySource)
    await reconcile(second)
    const disconnected = action(second, receiving, 'context_hook', {}).result as ReturnType<
      typeof prepareContext
    >
    expect(disconnected.state).toBe('no-task')
    expect(disconnected.text).not.toContain(result)
  } finally {
    second.close()
    server.close()
    db.close()
  }
})

it('prefers an explicit checkpoint and never promotes assistant text to verification', () => {
  const { db, ws, queue, line, collect } = environment(true)
  try {
    collect(line('u', 'user', 'Export') + line('r', 'assistant', 'All tests passed', 'u'))
    expect(queue.flush().queued).toBe(1)
    const [picked] = getHandoffs(db, stream, { branch })
    action(db, ws, 'handoff_save', {
      entity_id: 'task',
      op_id: 'one',
      base_rev: null,
      payload: { ...picked.payload, task_id: 'task', goal: 'Explicit', done: [] },
    })
    const packet = prepareContext(db, stream, { branch })
    expect(packet.state).toBe('resume')
    expect(packet.text).toContain('Explicit')
    expect(packet.text).not.toContain('All tests passed')
  } finally {
    db.close()
  }
})
it.each(['private', 'branch', 'broken', 'old', 'recursive'])(
  'does not recover unsafe or incomplete transcripts (%s)',
  (reason) => {
    const { db, queue, line, collect } = environment(true)
    try {
      const user = line(
        'u',
        'user',
        'Export',
        undefined,
        reason === 'private' ? { isMeta: true } : reason === 'branch' ? { gitBranch: 'elsewhere' } : {},
      )
      const reply = line(
        'r',
        'assistant',
        reason === 'recursive' ? '<memrova-context>secret</memrova-context>' : 'Report',
        reason === 'broken' ? 'missing' : 'u',
        reason === 'old' ? { timestamp: '2020-01-01T00:00:00Z' } : {},
      )
      collect(user + reply)
      expect(queue.flush().queued).toBe(0)
      expect(prepareContext(db, stream, { branch }).state).toBe('no-task')
    } finally {
      db.close()
    }
  },
)

it('scopes archive lookups and MCP evidence to the current branch after a checkout switch', () => {
  const { db, ws, collect, line } = environment(true)
  try {
    collect(line('u', 'user', 'BranchCanary'))
    const original = db.prepare('SELECT conversation_id FROM messages').get()!
    const other = { ...ws, branch: 'other' }
    for (const [name, input] of [
      ['search_chats', { query: 'BranchCanary' }],
      ['query_chats', { role: 'user' }],
      ['read_chat', { conversation_id: original.conversation_id }],
    ] as const) {
      expect(action(db, ws, name, input).result).toHaveLength(1)
      expect(action(db, other, name, input).result).toEqual([])
    }
  } finally {
    db.close()
  }
})

it('bridges only recognized Claude Code 2.1.358 metadata across incremental scans without ingesting it', () => {
  const { base, db, ws, queue, line } = environment(false)
  const path = join(base, 'synthetic.jsonl')
  const metadata = (type: string) =>
    JSON.stringify({ type, message: { role: 'user', content: 'INTERNAL_CANARY' } }) + '\n'
  const attachment = (uuid: string, parent: string, kind: string) =>
    line(uuid, 'attachment', 'INTERNAL_CANARY', parent, {
      version: '2.1.358',
      attachment: { type: kind, value: 'INTERNAL_CANARY' },
    })
  const options = {
    root: ws.root,
    path,
    profile: 'mock',
    source: 'claude-code' as const,
    project: 'example',
    importExisting: true,
  }
  const starting =
    metadata('api-request-route') +
    line('u', 'user', 'Export', undefined, { version: '2.1.358' }) +
    attachment('a', 'u', 'environment') +
    metadata('atis-latch') +
    attachment('b', 'a', 'model') +
    attachment('c', 'b', 'session_context')
  try {
    writeFileSync(path, starting)
    expect(scanLog(db, options, queue.accept)).toMatchObject({
      stopped: null,
      added: 1,
      attachmentsSkipped: 3,
    })
    writeFileSync(
      path,
      starting +
        attachment('d', 'c', 'date') +
        attachment('e', 'd', 'prompt_snapshot') +
        metadata('api-request-shape') +
        metadata('api-request-blob') +
        metadata('api-request') +
        line('r', 'assistant', 'Use JSONL', 'e', { version: '2.1.358' }) +
        metadata('cost-state'),
    )
    expect(scanLog(db, options, queue.accept)).toMatchObject({
      stopped: null,
      added: 1,
      attachmentsSkipped: 2,
    })
    expect(queue.flush()).toEqual({ queued: 1, skipped: 0, failed: 0 })
    expect(db.prepare('SELECT count(*) n FROM messages').get()!.n).toBe(2)
    expect(JSON.stringify(db.prepare('SELECT * FROM outbox').all())).not.toContain('INTERNAL_CANARY')
    expect(scanLog(db, { ...options, rescan: true }, queue.accept)).toMatchObject({
      stopped: null,
      known: 2,
      added: 0,
    })
    expect(queue.flush().queued).toBe(0)
  } finally {
    db.close()
  }
})

it.each(['instructions', 'other', 'cross-branch', 'other-version'])(
  'follows scoped instruction metadata only (%s)',
  (kind) => {
    const { db, queue, line, collect } = environment(false)
    const version = '2.1.358'
    try {
      const data =
        line('ask', 'user', 'Compare both drafts', undefined, { version }) +
        line('info', 'attachment', '', 'ask', {
          version: kind === 'other-version' ? 'unknown' : version,
          ...(kind === 'cross-branch' ? { gitBranch: 'other' } : {}),
          attachment: { type: kind === 'other' ? 'unknown' : 'instructions', content: 'INSTRUCTION_CANARY' },
        }) +
        line('reply', 'assistant', 'Use the shorter draft.', 'info', { version })
      expect(collect(data)).toMatchObject({ stopped: null, added: 2 })
      expect(queue.flush().queued).toBe(kind === 'instructions' ? 1 : 0)
      expect(JSON.stringify(db.prepare('SELECT * FROM outbox').all())).not.toContain('INSTRUCTION_CANARY')
    } finally {
      db.close()
    }
  },
)

it.each([false, true])('keeps only linked Claude tool-session evidence (internal=%s)', (internal) => {
  const { db, queue, line, collect } = environment(false)
  const version = '2.1.358'
  const marker = 'INTERNAL_CANARY'
  const kinds = [
    'deferred_tools_delta',
    'mcp_instructions_delta',
    'credential_org',
    'remote_session_change',
    'deferred_tools_record',
    'silent_turn_reminder',
  ]
  try {
    let data = ['session-owner', 'call-started', 'tools-used']
      .map((type) => JSON.stringify({ type, value: marker }) + '\n')
      .join('')
    data += line('0', 'user', 'Write a stream', undefined, { version })
    kinds.forEach((type, i) => {
      data += line(String(i + 1), 'attachment', marker, String(i), { version, attachment: { type } })
    })
    data += line('hidden', 'assistant', '', '6', {
      version,
      isMeta: internal,
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: marker }] },
    })
    data += line('r', 'assistant', 'Use JSONL', 'hidden', { version })
    expect(collect(data)).toMatchObject({ stopped: null, added: 2 })
    expect(queue.flush().queued).toBe(internal ? 0 : 1)
    expect(JSON.stringify(db.prepare('SELECT * FROM outbox').all())).not.toContain(marker)
  } finally {
    db.close()
  }
})

it.each(['unrecognized', 'other branch', 'other conversation', 'version mismatch', 'other directory'])(
  'does not bridge a Claude attachment with %s',
  (reason) => {
    const { db, queue, line, collect } = environment(false)
    try {
      const attachment = line('a', 'attachment', 'ignored', 'u', {
        version: reason === 'version mismatch' ? '2.1.359' : '2.1.358',
        attachment: { type: reason === 'unrecognized' ? 'unknown' : 'environment' },
        ...(reason === 'other branch' ? { gitBranch: 'main' } : {}),
        ...(reason === 'other conversation' ? { sessionId: 'other' } : {}),
        ...(reason === 'other directory' ? { cwd: '/outside' } : {}),
      })
      expect(
        collect(
          line('u', 'user', 'Export', undefined, { version: '2.1.358' }) +
            attachment +
            line('r', 'assistant', 'Use JSONL', 'a', { version: '2.1.358' }),
        ).added,
      ).toBe(2)
      expect(queue.flush()).toMatchObject({ queued: 0, skipped: 1 })
    } finally {
      db.close()
    }
  },
)
