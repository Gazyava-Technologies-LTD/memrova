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
