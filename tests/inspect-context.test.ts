import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { action } from '../apps/daemon/actions.js'
import { cache } from '../apps/daemon/cache.js'
import { invoke, serve } from '../apps/daemon/ipc.js'
import { inspectContext, markDelivery, prepareContext } from '../packages/memory/index.js'
import { tools } from '../packages/mcp/tools.js'
import { applyOwner, deleteEntity } from '../packages/sync/index.js'

const cli = resolve('dist/apps/cli/index.js')
const stream = 'project:inspect'
const text = 'Synthetic handoff content'
const original = 'a'.repeat(64)

function run(home: string, root: string, args: string[], input?: unknown) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const processCall = execFile(
      process.execPath,
      [cli, ...args, '--home', home, '--root', root, '--json'],
      { cwd: root, timeout: 5000 },
      (error, stdout, stderr) => {
        if (!error) resolve({ code: 0, stdout, stderr })
        else if (typeof error.code === 'number') resolve({ code: error.code, stdout, stderr })
        else reject(error)
      },
    )
    processCall.stdin!.end(input === undefined ? undefined : JSON.stringify(input))
  })
}

function reportId(result: unknown) {
  if (
    !result ||
    typeof result !== 'object' ||
    !('context_id' in result) ||
    typeof result.context_id !== 'string'
  )
    throw new Error('Expected a context packet ID')
  return result.context_id
}

function git(root: string, ...args: string[]) {
  execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
}

async function withDaemon(
  local: boolean,
  exercise: (fixture: {
    home: string
    root: string
    wrongRoot: string
    db: ReturnType<typeof cache>
    ws: { root: string; stream: string; local: boolean; branch: string; device: string }
  }) => Promise<void>,
) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'mem-inspect-')))
  const home = join(base, 'home')
  const root = join(base, 'project')
  const wrongRoot = join(base, 'other')
  const ws = { root, stream, local, branch: 'main', device: local ? 'local' : 'device-test' }
  mkdirSync(root)
  mkdirSync(wrongRoot)
  git(root, 'init', '-q', '-b', 'main')
  const db = cache(home, local)
  const daemon = await serve(home, db, ws)
  try {
    await exercise({ home, root, wrongRoot, db, ws })
  } finally {
    await new Promise<void>((complete, fail) => daemon.close((error) => (error ? fail(error) : complete())))
    db.close()
    rmSync(base, { recursive: true, force: true })
  }
}

function seed(db: ReturnType<typeof cache>) {
  expect(
    applyOwner(db, stream, {
      type: 'message.put',
      op_id: 'source',
      entity_id: original,
      base_rev: null,
      payload: {
        id: original,
        conversation_id: original,
        native_id: original,
        native_key: original,
        source: 'fixture',
        profile: 'demo',
        seq: 1,
        role: 'user',
        kind: 'text',
        occurred_at: '2026-01-02T03:04:05.000Z',
        redacted_text: text,
        origin_type: 'export',
        branch: 'main',
      },
    }).outcome,
  ).toBe('applied')
  expect(
    applyOwner(db, stream, {
      type: 'handoff.save',
      op_id: 'handoff',
      entity_id: 'task',
      base_rev: null,
      payload: {
        task_id: 'task',
        branch: 'main',
        goal: text,
        done: [],
        checks: [],
        pending: [],
        failed_attempts: [],
        dirty_paths: [],
        next: 'Check the fixture',
        sources: [original],
      },
    }).outcome,
  ).toBe('applied')
}

it.skipIf(!process.getuid)(
  'looks up the latest CLI SessionStart report without emitting context or changing its receipt',
  async () => {
    await withDaemon(true, async ({ home, root, db, ws }) => {
      const inspect = async (...args: string[]) => {
        const output = await run(home, root, ['inspect-context', ...args])
        expect(output.code, output.stderr).toBe(0)
        return JSON.parse(output.stdout)
      }
      expect(await inspect('--local')).toMatchObject({ stream, branch: 'main', local: true, result: null })
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='context_log'").get()).toBeUndefined()
      seed(db)
      const hook = await run(home, root, ['hook'], { hook_event_name: 'SessionStart', cwd: root })
      expect(hook.code).toBe(0)
      const injected = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext
      expect(injected).toContain(text)
      const contextId = injected.match(/<memrova-context id="([^"]+)"/)[1]
      const latest = (await inspect('--local')).result
      expect(latest).toMatchObject({
        context_id: contextId,
        origin: 'hook',
        state: 'resume',
        delivery: 'sent',
        sent_at: expect.any(String),
        acknowledged_at: null,
        included: [{ entity_id: 'task', revision: 1, reason: 'active task' }],
      })
      expect(latest).not.toHaveProperty('text')
      expect(latest).not.toHaveProperty('local_scope')
      expect(JSON.stringify(latest)).not.toContain(text)
      expect(inspectContext(db, contextId)).not.toHaveProperty('local_scope')

      const manual = reportId((await invoke(home, root, 'context_get', {})).result)
      expect((await inspect()).result.context_id).toBe(contextId)
      expect((await inspect(manual)).result).toMatchObject({ origin: 'request', delivery: 'sent' })
      expect(markDelivery(db, manual, 'acknowledged')).toBe(true)
      expect((await inspect(manual)).result).toMatchObject({
        delivery: 'acknowledged',
        acknowledged_at: expect.any(String),
      })
      const prepared = reportId(action(db, ws, 'context_get', {}).result)
      expect((await inspect(prepared)).result).toMatchObject({
        delivery: 'prepared',
        sent_at: null,
        acknowledged_at: null,
      })
      expect(inspectContext(db, prepared)).toMatchObject({ delivery: 'prepared', sent_at: null })

      const before = db.prepare('SELECT * FROM context_log ORDER BY rowid').all()
      const fingerprints = db.prepare('SELECT * FROM context_fingerprints ORDER BY digest').all()
      expect(deleteEntity(db, stream, original)).toMatchObject({ entity_ids: ['task', original] })
      expect((await inspect()).result).toMatchObject({
        context_id: contextId,
        delivery: 'sent',
        included: [],
      })
      expect(db.prepare('SELECT * FROM context_log ORDER BY rowid').all()).toEqual(before)
      expect(db.prepare('SELECT * FROM context_fingerprints ORDER BY digest').all()).toEqual(fingerprints)
      const empty = await invoke(home, root, 'context_hook', { budget: 0 })
      expect(empty.result).toMatchObject({ text: '' })
      expect((await inspect()).result).toMatchObject({
        context_id: reportId(empty.result),
        origin: 'hook',
        delivery: 'prepared',
        sent_at: null,
        acknowledged_at: null,
      })
      expect(tools).not.toHaveProperty('context_inspect')
      expect(tools).not.toHaveProperty('context_hook')
    })
  },
  15_000,
)

it.skipIf(!process.getuid)(
  'rejects explicit receipts across roots, projects, branches, modes and device identities',
  async () => {
    await withDaemon(false, async ({ home, root, wrongRoot, db, ws }) => {
      const record = (overrides = {}) =>
        reportId(action(db, { ...ws, ...overrides }, 'context_hook', {}).result)
      const latest = async () => (await invoke(home, root, 'context_inspect', {})).result
      const reject = async (id: string, requestRoot = root, ...options: string[]) => {
        const reply = await run(home, requestRoot, ['inspect-context', id, ...options])
        expect(reply.code).toBe(1)
        expect(reply.stdout).toBe('')
      }
      const primary = record()
      const legacy = prepareContext(db, stream, { branch: 'main' }).context_id
      for (const other of [
        legacy,
        record({ root: wrongRoot }),
        record({ stream: 'project:other' }),
        record({ local: true, device: 'local' }),
        record({ device: 'other-device' }),
      ])
        await reject(other)
      await reject(primary, wrongRoot)
      await reject(primary, root, '--local')
      expect(await latest()).toMatchObject({ context_id: primary, delivery: 'prepared' })
      git(root, 'symbolic-ref', 'HEAD', 'refs/heads/feature')
      expect(await latest()).toBeNull()
      await reject(primary)
      const feature = record()
      expect(await latest()).toMatchObject({ context_id: feature })
      git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main')
      expect(await latest()).toMatchObject({ context_id: primary, delivery: 'prepared' })
      await reject(feature)
    })
  },
  15_000,
)

it.skipIf(!process.getuid)(
  'suppresses automatic context in private, paused and ignored workspaces',
  async () => {
    await withDaemon(true, async ({ root, db, ws }) => {
      seed(db)
      for (const flags of [{ private: true }, { paused: true }]) {
        expect(() => action(db, { ...ws, ...flags }, 'context_hook', {})).toThrow(/disabled/)
      }
      const { writeFileSync } = await import('node:fs')
      writeFileSync(join(root, '.memoryignore'), '*')
      expect(() => action(db, ws, 'context_hook', {})).toThrow(/disabled/)
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_log'").get()).toBeUndefined()
    })
  },
)
