import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { createServer } from '../apps/server/index.js'
import { graphEvidenceResult, graphNeighborhoodResult, graphResult } from '../packages/core/http.js'
import { connect, file, transaction } from '../packages/database/index.js'
import type { Memory } from '../packages/memory/schema.js'
import { applyOwner, deleteEntity } from '../packages/sync/index.js'

it('pages beyond 100 sourced nodes and follows current links without widening scope', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-graph-'))
  const password = randomUUID()
  await setup(home, password)
  const app = createServer({ home })
  const protocol = { 'x-memrova-protocol': '1' }
  const stream = 'project:graph-test'
  const scope = { stream, branch: 'main' }
  const original = 'a'.repeat(64)
  const edgeProof = 'b'.repeat(64)
  const foreignProof = 'c'.repeat(64)
  const removedProof = 'd'.repeat(64)
  const conflictedProof = 'e'.repeat(64)
  const conversation = 'f'.repeat(64)
  try {
    const login = await app.inject({
      method: 'POST',
      url: '/v1/login',
      headers: protocol,
      payload: { password },
    })
    const headers = { ...protocol, authorization: `Bearer ${login.json().token}` }
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload })
    expect((await post('/v1/projects', { id: 'graph-test' })).statusCode).toBe(200)
    using db = connect(file(home, 'graph-test')).db
    function message(id: string, branch: string, text: string, base_rev: number | null = null) {
      return applyOwner(db, stream, {
        type: 'message.put',
        op_id: randomUUID(),
        entity_id: id,
        base_rev,
        payload: {
          id,
          conversation_id: conversation,
          source: 'codex',
          profile: 'fixture',
          native_id: id,
          native_key: id,
          seq: id.charCodeAt(0),
          role: 'user',
          kind: 'text',
          occurred_at: '2026-01-01T00:00:00.000Z',
          redacted_text: text,
          origin_type: 'log',
          branch,
        },
      })
    }
    const base = (body: string): Memory => ({
      kind: 'fact',
      status: 'observed',
      body,
      evidence: [{ message_id: original }],
    })
    function memory(entity_id: string, fields: Partial<Memory> = {}, baseRev?: number) {
      const common = { op_id: randomUUID(), entity_id, payload: { ...base(entity_id), ...fields } }
      const result = applyOwner(
        db,
        stream,
        baseRev
          ? { ...common, type: 'memory.update', base_rev: baseRev }
          : { ...common, type: 'memory.create', base_rev: null },
      )
      expect(result.outcome, `${entity_id}: ${result.code}`).toBe('applied')
    }
    for (const [id, branch, description] of [
      [original, 'main', 'Original node proof.'],
      [edgeProof, 'main', 'Original relationship proof.'],
      [foreignProof, 'private', 'Foreign source must stay out.'],
      [removedProof, 'main', 'Source to erase.'],
      [conflictedProof, 'main', 'Source to dispute.'],
    ])
      expect(message(id, branch, description).outcome).toBe('applied')
    const edge = (target: string, evidence = edgeProof): NonNullable<Memory['edges']>[number] => ({
      target,
      relation: 'depends_on',
      evidence,
    })
    memory('target-old', { body: 'ПРОВЕРКА архивного узла «связь»', kind: 'decision' })
    memory('foreign-node', { branch: 'private' })
    memory('scoped-device', { device: 'foreign-device' })
    memory('scoped-worktree', { branch: 'main', worktree: 'checkout-b' })
    memory('expired-node', { expires_at: '2000-01-01T00:00:00.000Z' })
    memory('done-node', { lifecycle: 'done' })
    memory('outdated-node', { status: 'outdated' })
    memory('wrong-source-branch', { evidence: [{ message_id: foreignProof }] })
    const anchor = {
      body: 'Main graph anchor.',
      kind: 'architecture',
      edges: [
        edge('target-old'),
        edge('target-old'),
        edge('foreign-node'),
        edge('scoped-device'),
        edge('scoped-worktree'),
        edge('expired-node'),
        edge('done-node'),
        edge('outdated-node'),
        edge('wrong-source-branch'),
        edge('target-old', foreignProof),
        edge('target-old', conflictedProof),
      ],
    } satisfies Partial<Memory>
    memory('anchor', anchor)
    for (let i = 0; i < 16; i++)
      memory(`incoming-${String(i).padStart(2, '0')}`, { edges: [edge('anchor', original)] })
    memory('old-reference', { edges: [edge('anchor')] })
    memory('old-reference', { edges: [] }, 1)
    memory('deleted-source-node', { evidence: [{ message_id: removedProof }] })
    deleteEntity(db, stream, removedProof)
    transaction(db, () => {
      for (let i = 0; i < 125; i++)
        memory(`filler-${i}`, { body: `Independent filler ${i}. ${'Я'.repeat(1600)}` })
    })
    memory('anchor', { ...anchor, body: 'Main graph anchor updated.' }, 1)
    expect(message(conflictedProof, 'main', 'Updated proof.', 1).outcome).toBe('applied')
    expect(message(conflictedProof, 'main', 'Disputed proof.', 1).outcome).toBe('conflict')

    const graph = (data: object = {}) => post('/v1/graph', { ...scope, ...data })
    const inspect = (entity_id: string, data: object = {}) =>
      post('/v1/graph/neighborhood', { ...scope, entity_id, ...data })
    const first = await graph()
    expect(first.statusCode, first.body).toBe(200)
    const firstPage = graphResult.parse(first.json())
    expect(firstPage.nodes).toHaveLength(20)
    expect(firstPage.nodes[0].entity_id).toBe('anchor')
    expect(firstPage.links).toHaveLength(0)
    expect(firstPage.nodes[1].body).toHaveLength(241)
    expect(Buffer.byteLength(first.body)).toBeLessThan(128 * 1024)
    expect(first.body).not.toContain('redacted_text')
    expect((await graph({ branch: 'private', cursor: firstPage.cursor })).json().code).toBe('invalid_cursor')
    expect((await graph({ query: 'changed', cursor: firstPage.cursor })).json().code).toBe('invalid_cursor')
    expect((await graph({ cursor: 'bad' })).statusCode).toBe(400)
    const all = firstPage.nodes.map(({ entity_id }) => entity_id)
    let cursor = firstPage.cursor
    while (cursor) {
      const response = await graph({ cursor })
      expect(response.statusCode, response.body).toBe(200)
      const page = graphResult.parse(response.json())
      all.push(...page.nodes.map(({ entity_id }) => entity_id))
      cursor = page.cursor
      expect(all.length).toBeLessThanOrEqual(144)
    }
    expect(new Set(all).size).toBe(all.length)
    expect(all.length).toBe(144)
    expect(all.indexOf('target-old')).toBeGreaterThan(100)
    for (const hidden of [
      'foreign-node',
      'scoped-device',
      'scoped-worktree',
      'expired-node',
      'done-node',
      'outdated-node',
      'wrong-source-branch',
      'deleted-source-node',
    ]) {
      expect(all).not.toContain(hidden)
      expect((await inspect(hidden)).statusCode).toBe(404)
    }
    expect((await inspect('scoped-worktree', { worktree: 'checkout-b' })).statusCode).toBe(200)
    expect((await inspect('anchor', { device: 'foreign-device' })).statusCode).toBe(400)
    expect((await inspect('anchor', { stream: 'global' })).statusCode).toBe(404)
    const search = graphResult.parse(
      (await graph({ query: 'проверка архивного', kind: 'decision', relation: 'depends_on' })).json(),
    )
    expect(search.nodes.map(({ entity_id }) => entity_id)).toEqual(['target-old'])
    expect(graphResult.parse((await graph({ query: 'TARGET-OLD' })).json()).nodes).toEqual(search.nodes)

    const focus = await inspect('anchor')
    expect(focus.statusCode, focus.body).toBe(200)
    const neighbors = graphNeighborhoodResult.parse(focus.json())
    expect(neighbors.links).toHaveLength(12)
    expect(neighbors.node.sources).toEqual([{ message_id: original, conversation_id: conversation }])
    expect(neighbors.links.every(({ target }) => target === 'anchor')).toBe(true)
    const next = await inspect('anchor', { cursor: neighbors.cursor })
    expect(next.statusCode, next.body).toBe(200)
    const last = graphNeighborhoodResult.parse(next.json())
    expect(last.cursor).toBeNull()
    expect(last.links).toHaveLength(5)
    expect(last.links.at(-1)).toEqual({
      from: 'anchor',
      target: 'target-old',
      relation: 'depends_on',
      source: { message_id: edgeProof, conversation_id: conversation },
    })
    expect((await inspect('target-old', { cursor: neighbors.cursor })).json().code).toBe('invalid_cursor')
    expect(graphNeighborhoodResult.parse((await inspect('target-old')).json()).links).toEqual([
      last.links.at(-1),
    ])
    expect(
      graphNeighborhoodResult.parse((await inspect('anchor', { relation: 'supersedes' })).json()).links,
    ).toEqual([])

    const evidence = (data: object = {}) =>
      post('/v1/graph/evidence', {
        ...scope,
        entity_id: 'anchor',
        revision: 2,
        message_id: edgeProof,
        conversation_id: conversation,
        edge: { target: 'target-old', relation: 'depends_on' },
        ...data,
      })
    const cited = await evidence()
    expect(cited.statusCode, cited.body).toBe(200)
    expect(graphEvidenceResult.parse(cited.json()).redacted_text).toBe('Original relationship proof.')
    const nodeSource = await evidence({ message_id: original, edge: undefined })
    expect(nodeSource.statusCode, nodeSource.body).toBe(200)
    expect(graphEvidenceResult.parse(nodeSource.json()).redacted_text).toBe('Original node proof.')
    expect((await evidence({ edge: undefined })).statusCode).toBe(404)
    expect((await evidence({ revision: 1 })).statusCode).toBe(404)
    expect((await evidence({ message_id: foreignProof })).statusCode).toBe(404)
    expect((await evidence({ message_id: conflictedProof })).statusCode).toBe(404)
    expect((await evidence({ edge: { target: 'foreign-node', relation: 'depends_on' } })).statusCode).toBe(
      404,
    )
    expect((await evidence({ conversation_id: 'bogus' })).statusCode).toBe(404)
    expect(message(edgeProof, 'main', 'Edited proof.', 1).outcome).toBe('applied')
    expect((await evidence()).statusCode).toBe(404)
    expect(graphNeighborhoodResult.parse((await inspect('target-old')).json()).links).toEqual([])

    for (let i = 0; i < 20; i++) {
      memory(`dense-${i}`, {
        body: `Dense record ${i} ${'😀Я"'.repeat(1600)}`,
        edges: Array.from({ length: i }, (_, j) => edge(`dense-${j}`, original)),
      })
    }
    const dense = await graph({ query: 'dense-' })
    expect(dense.statusCode, dense.body).toBe(200)
    const capped = graphResult.parse(dense.json())
    expect(capped.nodes).toHaveLength(20)
    expect(capped.links).toHaveLength(80)
    expect(capped.more_links).toBe(true)
    expect(Buffer.byteLength(dense.body)).toBeLessThan(128 * 1024)
    const denseNeighbors = await inspect('dense-19')
    const densePage = graphNeighborhoodResult.parse(denseNeighbors.json())
    expect(densePage.links).toHaveLength(12)
    expect(densePage.node.body).toBe(`Dense record 19 ${'😀Я"'.repeat(1600)}`)
    expect(densePage.cursor).toBeTruthy()
    expect(Buffer.byteLength(denseNeighbors.body)).toBeLessThan(128 * 1024)

    const pair = await post('/v1/pairings', {})
    const device = await app.inject({
      method: 'POST',
      url: '/v1/pairings/claim',
      headers: protocol,
      payload: { name: 'Graph fixture device', code: pair.json().code, version: '1' },
    })
    for (const [url, payload] of [
      ['/v1/graph', scope],
      ['/v1/graph/neighborhood', { ...scope, entity_id: 'anchor' }],
      ['/v1/graph/evidence', scope],
    ] as const) {
      expect((await app.inject({ method: 'POST', url, headers: protocol, payload })).statusCode).toBe(401)
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...protocol, authorization: `Bearer ${device.json().token}` },
            payload,
          })
        ).statusCode,
      ).toBe(403)
    }
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})
