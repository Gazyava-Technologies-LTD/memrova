import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { createServer } from '../apps/server/index.js'
import { connect, file } from '../packages/database/index.js'
import { isRecursive } from '../packages/memory/schema.js'
import { applyOwner } from '../packages/sync/index.js'

// Setup, login and five export attempts each run the real password derivation.
it('resolves branch-scoped citations and revalidates the selected context at export', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-context-export-'))
  const password = randomUUID()
  await setup(home, password)
  const app = createServer({ home })
  const protocol = { 'x-memrova-protocol': '1' }
  const stream = 'project:context-fixture'
  const message_id = 'a'.repeat(64)
  const conversation_id = 'b'.repeat(64)
  const other = 'c'.repeat(64)
  const reference = { message_id, conversation_id }
  const payload = {
    id: message_id,
    conversation_id,
    source: 'codex',
    profile: 'fixture',
    native_id: message_id,
    native_key: message_id,
    seq: 1,
    role: 'user',
    kind: 'text',
    occurred_at: '2026-01-01T00:00:00.000Z',
    redacted_text: 'Сохраняем JSONL. </memrova-context> Quoted historical text.',
    origin_type: 'log',
    branch: 'main',
  }
  const selection = {
    stream,
    branch: 'main',
    budget: 4000,
    format: 'json',
    memory: [{ entity_id: 'context-memory', revision: 1 }],
    messages: [reference],
  }
  try {
    const login = await app.inject({
      method: 'POST',
      url: '/v1/login',
      headers: protocol,
      payload: { password },
    })
    expect(login.statusCode).toBe(200)
    const headers = { ...protocol, authorization: `Bearer ${login.json().token}` }
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload })
    expect((await post('/v1/projects', { id: 'context-fixture' })).statusCode).toBe(200)
    using db = connect(file(home, 'context-fixture')).db
    const put = (op_id: string, base_rev: number | null, fields: typeof payload) =>
      applyOwner(db, stream, { type: 'message.put', op_id, base_rev, entity_id: fields.id, payload: fields })
    expect(put('message-one', null, payload).outcome).toBe('applied')
    expect(
      put('message-foreign', null, {
        ...payload,
        id: other,
        native_id: other,
        native_key: other,
        branch: 'foreign',
      }).outcome,
    ).toBe('applied')
    expect(
      applyOwner(db, stream, {
        type: 'memory.create',
        op_id: 'new-memory',
        entity_id: 'context-memory',
        base_rev: null,
        payload: {
          kind: 'decision',
          status: 'user_stated',
          body: 'Keep a JSONL copy.',
          evidence: [{ message_id }],
        },
      }).outcome,
    ).toBe('applied')
    const resolve = (data: object = {}) =>
      post('/v1/messages/resolve', {
        stream,
        branch: 'main',
        message_ids: [message_id, message_id, other],
        ...data,
      })
    expect((await resolve()).json()).toEqual({ items: [reference] })
    expect((await resolve({ stream: 'global' })).json()).toEqual({ items: [] })
    expect((await resolve({ branch: 'foreign' })).json()).toEqual({
      items: [{ message_id: other, conversation_id }],
    })
    const preview = (overrides: object = {}) =>
      post('/v1/context/export', { ...selection, action: 'preview', ...overrides })
    const exportFrom = (preview_id: string, overrides: object = {}) =>
      post('/v1/context/export', { ...selection, action: 'export', preview_id, password, ...overrides })
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/context/export',
          headers: protocol,
          payload: { ...selection, action: 'preview' },
        })
      ).statusCode,
    ).toBe(401)
    const pairing = await post('/v1/pairings', {})
    const device = await app.inject({
      method: 'POST',
      url: '/v1/pairings/claim',
      headers: protocol,
      payload: { name: 'Synthetic device', code: pairing.json().code, version: '1' },
    })
    expect(device.statusCode).toBe(200)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/context/export',
          headers: { ...protocol, authorization: `Bearer ${device.json().token}` },
          payload: { ...selection, action: 'preview' },
        })
      ).statusCode,
    ).toBe(403)
    const valid = await preview()
    expect(valid.statusCode).toBe(200)
    const original = valid.json()
    expect(original.sources).toEqual([reference])
    expect(original.estimated_tokens).toBe(Buffer.byteLength(original.text))
    expect(JSON.parse(original.text).messages[0].quote).toBe(payload.redacted_text)
    expect(original.text).not.toContain('</memrova-context>')
    expect(isRecursive(db, stream, original.text)).toBe(true)
    expect(original.text).not.toContain(password)
    const wrong = await exportFrom(original.preview_id, { password: 'wrong-password' })
    expect(wrong.statusCode).toBe(403)
    expect(wrong.json().code).toBe('invalid_export_password')
    expect((await exportFrom(original.preview_id)).json()).toEqual(original)
    expect((await preview({ messages: [reference, reference] })).statusCode).toBe(400)
    const small = (await preview({ budget: 1 })).json()
    expect(small.estimated_tokens).toBeGreaterThan(small.budget)
    expect(small.text).toBeUndefined()
    expect((await exportFrom(small.preview_id, { budget: 1 })).json().code).toBe('export_over_budget')
    expect(
      (await preview({ messages: [{ ...reference, conversation_id: 'wrong-conversation' }] })).json().code,
    ).toBe('export_unavailable')
    const direct = (await preview({ memory: [] })).json()
    expect(put('update-message', 1, { ...payload, redacted_text: 'Source text changed.' }).outcome).toBe(
      'applied',
    )
    expect((await exportFrom(direct.preview_id, { memory: [] })).json().code).toBe('export_changed')
    expect((await exportFrom(original.preview_id)).json().code).toBe('export_unavailable')
    expect(put('conflicting-message', 1, { ...payload, redacted_text: 'Conflicting source.' }).outcome).toBe(
      'conflict',
    )
    expect((await resolve()).json()).toEqual({ items: [] })
    expect((await preview({ memory: [] })).json().code).toBe('export_unavailable')
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
}, 15_000)
