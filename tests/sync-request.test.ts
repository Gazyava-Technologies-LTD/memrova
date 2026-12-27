import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'
import { cache } from '../apps/daemon/cache.js'
import { syncWithRequests } from '../apps/daemon/requested-sync.js'
import { Client } from '../packages/sdk/index.js'

it('targets one bound daemon and confirms only a fresh committed cursor from that device', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-request-'))
  const password = randomUUID()
  let now = Date.now()
  const run = () => start({ home, clock: () => now }, '127.0.0.1', 0)
  let server: Awaited<ReturnType<typeof run>> | undefined
  try {
    await setup(home, password)
    server = await run()
    const guest = new Client(server.url)
    const owner = await guest.login(password)
    const one = await guest.claim('A', (await owner.issuePairing()).code)
    const two = await guest.claim('B', (await owner.issuePairing()).code)
    const a = new Client(server.url, one.token)
    const b = new Client(server.url, two.token)
    await owner.createProject('sample')
    const stream = 'project:sample'
    const path = '/v1/devices/' + one.id + '/sync'
    await expect(a.request(path, undefined, 'POST')).rejects.toMatchObject({ statusCode: 403 })
    await expect(owner.getSyncRequest(one.id)).resolves.toBeNull()
    const reader = (await a.events(AbortSignal.timeout(7000)))
      .pipeThrough(new TextDecoderStream())
      .getReader()
    try {
      expect((await reader.read()).value).toContain(': connected')
      const pending = await owner.requestSync(one.id)
      expect(pending.state).toBe('pending')
      expect((await reader.read()).value).toContain('event: sync')
      expect(await owner.requestSync(one.id)).toEqual(pending)
      expect((await a.pullForSync({ stream })).request).toBeNull()
      await a.bindProject({ project_id: 'sample', profile: 'fixture', root_hash: 'a'.repeat(64) })
      await b.bindProject({ project_id: 'sample', profile: 'fixture', root_hash: 'b'.repeat(64) })
      const { page, request } = await a.pullForSync({ stream })
      expect(request).toBe(pending.id)
      expect((await b.pullForSync({ stream })).request).toBeNull()
      expect(await a.pull({ stream })).toEqual(page)
      const ack = {
        id: pending.id,
        stream,
        epoch: page.epoch,
        cursor: page.cursor,
        rejected: 0,
        conflicts: 0,
      }
      await expect(owner.ackSync(ack)).rejects.toMatchObject({ statusCode: 403 })
      await expect(b.ackSync(ack)).rejects.toMatchObject({ statusCode: 404 })
      await expect(a.ackSync({ ...ack, cursor: 'invalid' })).rejects.toMatchObject({ statusCode: 409 })
      await expect(a.ackSync({ ...ack, stream: 'global' })).rejects.toMatchObject({ statusCode: 409 })
      await b.push({
        stream,
        epoch: page.epoch,
        barrier: page.barrier,
        operations: [
          {
            type: 'message.put',
            base_rev: null,
            op_id: 'put1',
            entity_id: '1'.repeat(64),
            payload: {
              id: '1'.repeat(64),
              native_id: '1'.repeat(64),
              native_key: '1'.repeat(64),
              conversation_id: '2'.repeat(64),
              source: 'fixture',
              profile: 'fixture',
              role: 'user',
              seq: 1,
              kind: 'text',
              branch: 'main',
              redacted_text: 'fixture',
              origin_type: 'log',
              occurred_at: '2026-01-01T10:00:00.000Z',
            },
          },
        ],
      })
      await expect(a.ackSync(ack)).rejects.toMatchObject({ statusCode: 409 })
      expect((await owner.getSyncRequest(one.id))?.state).toBe('pending')
      const fresh = await a.pullForSync({ stream })
      expect(fresh.page.events.length).toBe(1)
      const report = { ...ack, cursor: fresh.page.cursor, rejected: 1, conflicts: 2 }
      expect(await a.ackSync(report)).toEqual({ ok: true })
      expect(await a.ackSync(report)).toEqual({ ok: true })
      await expect(a.ackSync({ ...report, conflicts: 0 })).rejects.toMatchObject({ statusCode: 409 })
      expect((await a.pullForSync({ stream })).request).toBeNull()
      expect(await owner.getSyncRequest(one.id)).toMatchObject({
        state: 'acknowledged',
        stream,
        rejected: 1,
        conflicts: 2,
      })
    } finally {
      await reader.cancel()
    }
    const retry = await owner.requestSync(one.id)
    const db = cache(join(home, 'client'))
    try {
      db.exec(`CREATE TRIGGER reject_cursor BEFORE INSERT ON sync_cursors
        BEGIN SELECT RAISE(ABORT, 'fixture commit failed'); END`)
      await expect(syncWithRequests(db, stream, a)).rejects.toThrow('fixture commit failed')
      expect(await owner.getSyncRequest(one.id)).toEqual(retry)
      expect(db.prepare('SELECT count(*) n FROM messages').get()?.n).toBe(0)
      db.exec('DROP TRIGGER reject_cursor')
      await syncWithRequests(db, stream, a)
      expect(db.prepare('SELECT count(*) n FROM messages').get()?.n).toBe(1)
      expect(await owner.getSyncRequest(one.id)).toMatchObject({
        id: retry.id,
        state: 'acknowledged',
        stream,
        rejected: 0,
        conflicts: 0,
      })
    } finally {
      db.close()
    }
    const outstanding = await owner.requestSync(two.id)
    await server.app.close()
    server = await run()
    const after = await new Client(server.url).login(password)
    expect(await after.getSyncRequest(two.id)).toEqual(outstanding)
    const second = new Client(server.url, two.token)
    const { page } = await second.pullForSync({ stream })
    now += 300000
    expect((await after.getSyncRequest(two.id))?.state).toBe('expired')
    await expect(
      second.ackSync({
        id: outstanding.id,
        stream,
        cursor: page.cursor,
        epoch: page.epoch,
        conflicts: 0,
        rejected: 0,
      }),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect((await after.requestSync(two.id)).id).not.toBe(outstanding.id)
    await after.revokeDevice(two.id)
    expect((await after.getSyncRequest(two.id))?.state).toBe('revoked')
    await expect(after.requestSync(two.id)).rejects.toMatchObject({ statusCode: 409 })
  } finally {
    await server?.app.close()
    rmSync(home, { recursive: true, force: true })
  }
}, 15000)
