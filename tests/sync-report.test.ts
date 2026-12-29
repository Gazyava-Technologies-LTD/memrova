import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { cache } from '../apps/daemon/cache.js'
import { connect, file, migrate } from '../packages/database/index.js'
import { applyOwner, enqueue, sync, pull, deleteEntity } from '../packages/sync/index.js'
import { syncReport } from '../packages/sync/report.js'

it('compares isolated read snapshots without printing private values or including local pending commands', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memrova-sync-report-'))
  const home = join(root, 'server')
  const client = join(root, 'device')
  const stream = 'project:demo'
  migrate(home, ['demo'])
  const server = connect(file(home, 'demo'), false).db
  const db = cache(client)
  try {
    const expected = () => syncReport(home, 'demo', 'server')
    const actual = () => syncReport(client, 'demo', 'device')
    expect(actual).toThrow('boundary')
    expect(() => syncReport(home, 'missing', 'server')).toThrow()
    expect(existsSync(file(home, 'missing'))).toBe(false)
    expect(() => syncReport(home, '../other', 'server')).toThrow()
    const id = 'a'.repeat(64)
    const body = 'Only this synthetic session'
    const msg = {
      id,
      conversation_id: id,
      native_id: id,
      native_key: id,
      source: 'test',
      profile: 'test',
      seq: 1,
      role: 'user',
      kind: 'text',
      origin_type: 'log',
      occurred_at: '2026-01-01T04:05:06.000Z',
      redacted_text: body,
    }
    const operation = { type: 'message.put', entity_id: id, op_id: 'one', base_rev: null, payload: msg }
    expect(applyOwner(server, stream, operation).outcome).toBe('applied')
    const refresh = () =>
      sync(db, stream, {
        pull: async (query) => pull(server, query),
        push: async () => {
          throw Error('unexpected push')
        },
      })
    await refresh()
    const result = actual()
    expect(result.state).toEqual(expected().state)
    expect(result.queue).toMatchObject({ pending: 0, rejected: 0 })
    expect(result.state.counts).toEqual({ revisions: 1, heads: 1, conflicts: 0, sources: 0, deletions: 0 })
    expect(JSON.stringify(result)).not.toContain(id)
    expect(JSON.stringify(result)).not.toContain(body)
    expect(JSON.stringify(result)).not.toContain(stream)
    db.exec("UPDATE sync_revisions SET author='different'")
    expect(actual().state.sha256).not.toBe(result.state.sha256)
    db.prepare('UPDATE sync_revisions SET author=?').run(
      server.prepare('SELECT author FROM sync_revisions').get()!.author,
    )
    db.prepare("UPDATE sync_cursors SET epoch='other'").run()
    expect(actual().state.sha256).not.toBe(result.state.sha256)
    await refresh()
    expect(actual()).toEqual(result)
    deleteEntity(server, stream, id)
    expect(actual().state).not.toEqual(expected().state)
    await refresh()
    expect(actual().state).toEqual(expected().state)
    expect(actual().state.counts).toMatchObject({ revisions: 0, heads: 0, deletions: 1 })
    const next = 'b'.repeat(64)
    enqueue(db, stream, { ...operation, op_id: 'two', entity_id: next, payload: { ...msg, id: next } })
    enqueue(db, 'project:other', { ...operation, op_id: 'other' })
    expect(actual().state).toEqual(expected().state)
    expect(actual().queue).toMatchObject({ pending: 1, rejected: 0 })
    db.exec("UPDATE outbox SET state='rejected' WHERE stream='project:demo'")
    expect(actual().queue).toMatchObject({ pending: 0, rejected: 1 })
  } finally {
    db.close()
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 15_000)
