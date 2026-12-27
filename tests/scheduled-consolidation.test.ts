import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'
import { scheduleConsolidation } from '../apps/server/scheduled-consolidation.js'
import { loadJournal } from '../packages/backup/server.js'
import { connect, file, migrate } from '../packages/database/index.js'
import { fingerprint } from '../packages/memory/schema.js'
import { Client } from '../packages/sdk/index.js'
import { applyOwner } from '../packages/sync/index.js'

const stream = 'project:demo'
const body = 'Use JSONL for project export'
const intervalMs = 1000

function fixture(db: DatabaseSync, scope: string) {
  function source(label: string, text: string) {
    const id = createHash('sha256').update(label).digest('hex')
    const result = applyOwner(db, scope, {
      op_id: randomUUID(),
      entity_id: id,
      base_rev: null,
      type: 'message.put',
      payload: {
        id,
        conversation_id: id,
        native_id: id,
        native_key: id,
        source: 'generic',
        profile: 'fixture',
        kind: 'text',
        role: 'user',
        seq: 1,
        redacted_text: text,
        occurred_at: '2026-01-01T00:00:00Z',
        origin_type: 'log',
      },
    })
    expect(result.outcome).toBe('applied')
    return id
  }
  function memory(entity_id: string, message_id: string, text = body, duplicate = false, extra = {}) {
    const payload = { kind: 'fact', status: 'unverified', body: text, evidence: [{ message_id }], ...extra }
    const result = applyOwner(db, scope, {
      op_id: randomUUID(),
      entity_id,
      base_rev: null,
      type: 'memory.create',
      payload: duplicate ? { ...payload, body: 'Prior wording for ' + entity_id } : payload,
    })
    expect(result.outcome).toBe('applied')
    if (duplicate) {
      expect(
        applyOwner(db, scope, { op_id: randomUUID(), entity_id, base_rev: 1, type: 'memory.update', payload })
          .outcome,
      ).toBe('applied')
    }
  }
  return { source, memory }
}

it('runs only for the enabled project, pages its work, emits SSE, and keeps deletion barriers authoritative', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const root = mkdtempSync(join(tmpdir(), 'memrova-scheduled-consolidation-'))
  const home = join(root, 'server')
  const password = randomUUID()
  const journal = { path: join(root, 'deletions.mrv'), key: randomBytes(32) }
  let app: Awaited<ReturnType<typeof start>>['app'] | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    await setup(home, password)
    migrate(home, ['demo', 'other'])
    for (const project of ['demo', 'other', undefined]) {
      using db = connect(file(home, project), false).db
      const { source, memory } = fixture(db, project ? 'project:' + project : 'global')
      const a = source('a', body)
      const b = source('b', body)
      memory('a-canonical', a)
      memory('b-duplicate', b, body, true)
      if (project === 'demo') {
        for (let i = 0; i < 8; i++) memory('c-filler-' + i, a, 'Distinct body ' + i)
        memory('y-duplicate', source('c', body), body, true)
      }
    }
    const off = await start({ home }, '127.0.0.1', 0)
    app = off.app
    await vi.advanceTimersByTimeAsync(intervalMs * 2)
    await app.close()
    app = undefined
    using project = connect(file(home, 'demo'), false, true).db
    const initialHeads = project.prepare('SELECT revision FROM sync_heads WHERE entity_id=?')
    expect(initialHeads.get('b-duplicate')?.revision).toBe(2)
    await expect(start({ home, consolidation: { project: 'unknown' } }, '127.0.0.1', 0)).rejects.toThrow(
      'Choose an existing project',
    )
    const running = await start(
      { home, journal, consolidation: { project: 'demo', intervalMs } },
      '127.0.0.1',
      0,
    )
    app = running.app
    const anon = new Client(running.url)
    const owner = await anon.login(password)
    const grant = await anon.claim('synthetic device', (await owner.issuePairing()).code)
    const device = new Client(running.url, grant.token)
    reader = (await device.events()).getReader()
    expect(Buffer.from((await reader.read()).value!).toString()).toContain(': connected')
    const initial = await device.pull({ stream })
    const deletion = { stream, entity_id: 'a-canonical' }
    const stale = await owner.request('/v1/deletions/preview', deletion)

    await vi.advanceTimersByTimeAsync(intervalMs)
    expect(Buffer.from((await reader.read()).value!).toString()).toContain('data: {"stream":"project:demo"}')
    const first = await device.pull({ stream, cursor: initial.cursor, epoch: initial.epoch })
    expect(first.events).toMatchObject([
      { entity_id: 'a-canonical', revision: 2 },
      { entity_id: 'b-duplicate', revision: 3, payload: { status: 'outdated' } },
    ])
    expect(first.barrier).toBe(initial.barrier)
    expect(initialHeads.get('y-duplicate')?.revision).toBe(2)
    expect(
      await device.update(stream, {
        type: 'memory.update',
        op_id: randomUUID(),
        entity_id: 'b-duplicate',
        base_rev: 2,
        payload: {
          kind: 'fact',
          status: 'unverified',
          body: 'Delayed edit from another device',
          evidence: [{ message_id: createHash('sha256').update('b').digest('hex') }],
        },
      }),
    ).toMatchObject({ outcome: 'rejected', code: 'consolidated' })
    expect(
      loadJournal(journal.path, journal.key).streams.find(({ project }) => project === 'demo')?.ids,
    ).toEqual([])
    await expect(
      owner.request('/v1/deletions/confirm', { ...deletion, password, confirmation: stale.confirmation }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'preview_changed' })

    await vi.advanceTimersByTimeAsync(intervalMs)
    const second = await device.pull({ stream, cursor: first.cursor, epoch: first.epoch })
    expect(second.events).toMatchObject([
      { entity_id: 'a-canonical', revision: 3 },
      { entity_id: 'y-duplicate', revision: 3, payload: { status: 'outdated' } },
    ])
    await vi.advanceTimersByTimeAsync(intervalMs * 3)
    expect((await device.pull({ stream, cursor: second.cursor, epoch: second.epoch })).events).toEqual([])
    for (const untouched of ['global', 'project:other']) {
      const revision = (await device.pull({ stream: untouched })).events
        .filter((event) => event.entity_id === 'b-duplicate')
        .at(-1)
      expect(revision).toMatchObject({ revision: 2, payload: { status: 'unverified' } })
    }
    const live = await owner.request('/v1/deletions/preview', deletion)
    expect(
      await owner.request('/v1/deletions/confirm', {
        ...deletion,
        password,
        confirmation: live.confirmation,
      }),
    ).toMatchObject({ deleted: 3 })
    expect(
      loadJournal(journal.path, journal.key).streams.find(({ project }) => project === 'demo')?.ids,
    ).toEqual(expect.arrayContaining(['a-canonical', 'b-duplicate', 'y-duplicate']))
    await vi.advanceTimersByTimeAsync(intervalMs * 2)
    const archived = await device.pull({ stream, cursor: second.cursor, epoch: second.epoch })
    expect(archived.events.every((event) => event.kind === 'deleted')).toBe(true)
    expect(archived.events).toHaveLength(3)
  } finally {
    await reader?.cancel()
    await app?.close()
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps locks, conflicts and recursive evidence untouched in a scheduled pass', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const home = mkdtempSync(join(tmpdir(), 'memrova-scheduled-guard-'))
  let app: Awaited<ReturnType<typeof start>>['app'] | undefined
  try {
    await setup(home, randomUUID())
    migrate(home, ['demo'])
    {
      using db = connect(file(home, 'demo'), false).db
      const { source, memory } = fixture(db, stream)
      const normal = source('normal', 'Synthetic source')
      const recursive = source('recursive', 'Copied context originally lacked its markers')
      memory('lock-a', normal, 'Protected fact')
      memory('lock-b', normal, 'Protected fact', true, { locked: true })
      memory('conflict-a', normal, 'Conflicted fact')
      memory('conflict-b', normal, 'Conflicted fact', true)
      expect(
        applyOwner(db, stream, {
          op_id: randomUUID(),
          entity_id: 'conflict-b',
          base_rev: 1,
          type: 'memory.update',
          payload: {
            kind: 'fact',
            status: 'unverified',
            body: 'Diverging claim',
            evidence: [{ message_id: normal }],
          },
        }).outcome,
      ).toBe('conflict')
      memory('recursive-a', normal, 'Fact in copied context')
      memory('recursive-b', recursive, 'Fact in copied context', true)
      db.prepare('INSERT INTO context_fingerprints VALUES (?,?)').run(
        stream,
        fingerprint('Copied context originally lacked its markers'),
      )
    }
    app = (await start({ home, consolidation: { project: 'demo', intervalMs } }, '127.0.0.1', 0)).app
    await vi.advanceTimersByTimeAsync(intervalMs * 2)
    using reader = connect(file(home, 'demo'), false, true).db
    expect(
      reader.prepare("SELECT count(*) n FROM sync_revisions WHERE payload->>'status'='outdated'").get()?.n,
    ).toBe(0)
    expect(
      reader.prepare("SELECT conflicted FROM sync_heads WHERE entity_id='conflict-b'").get()?.conflicted,
    ).toBe(1)
  } finally {
    await app?.close()
    vi.useRealTimers()
    rmSync(home, { recursive: true, force: true })
  }
})

it('retries the same page after failure and stops all future passes when closing', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const app = Fastify()
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const run = vi
    .fn<(after?: string) => string | null>()
    .mockReturnValueOnce('page-1')
    .mockImplementationOnce(() => {
      throw new Error('test failure')
    })
    .mockReturnValueOnce(null)
  try {
    scheduleConsolidation(app, run, intervalMs)
    await app.ready()
    await vi.advanceTimersByTimeAsync(intervalMs * 3)
    expect(run.mock.calls).toEqual([[undefined], ['page-1'], ['page-1']])
    expect(error).toHaveBeenCalledTimes(1)
    await app.close()
    await vi.advanceTimersByTimeAsync(intervalMs * 2)
    expect(run).toHaveBeenCalledTimes(3)
  } finally {
    await app.close()
    error.mockRestore()
    vi.useRealTimers()
  }
})
