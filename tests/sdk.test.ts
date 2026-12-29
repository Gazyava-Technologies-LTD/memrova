import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { HTTPMethods } from 'fastify'
import { expect, expectTypeOf, it } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'
import { connect, file } from '../packages/database/index.js'
import { ApiError, Client, type HistoryMessage, type Operation, type Receipt } from '../packages/sdk/index.js'

it('round trips the client contract over HTTP and preserves permission and state failures', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-sdk-'))
  const password = randomUUID()
  let server: Awaited<ReturnType<typeof start>> | undefined
  try {
    await setup(home, password)
    server = await start({ home }, '127.0.0.1', 0)
    const unauthenticated = new Client(server.url)
    expect(await unauthenticated.health()).toEqual({ ok: true })
    const unauthorized = await unauthenticated.getOpenApi().catch((error: unknown) => error)
    expect(unauthorized).toBeInstanceOf(ApiError)
    expect(unauthorized).toMatchObject({
      statusCode: 401,
      code: 'unauthorized',
      requestId: expect.any(String),
      retryable: false,
      retryAfter: 0,
    })

    const owner = await unauthenticated.login(password)
    const issued = await owner.issuePairing()
    const firstGrant = await unauthenticated.claim('SDK test writer', issued.code)
    await expect(unauthenticated.claim('Replay', issued.code)).rejects.toMatchObject({
      code: 'invalid_pairing',
    })
    const secondGrant = await unauthenticated.claim('SDK test reader', (await owner.issuePairing()).code)
    const writer = new Client(server.url, firstGrant.token)
    const reader = new Client(server.url, secondGrant.token)
    const spec = await reader.getOpenApi()
    expect(spec.openapi).toBe('3.1.0')
    expect(Object.keys(spec.paths['/v1/projects'])).toEqual(['get', 'post'])
    expect(Object.keys(spec.paths['/v1/handoffs'])).toEqual(['get', 'post'])
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        expect(operation.responses.default.content).toHaveProperty('application/json')
        if (!operation['x-memrova-web-only'])
          expect(
            server.app.hasRoute({
              url: path.replaceAll('{id}', ':id'),
              method: method.toUpperCase() as HTTPMethods,
            }),
          ).toBe(true)
      }
    }
    expect(spec.paths['/v1/events'].get?.responses['200'].content).toHaveProperty('text/event-stream')
    expect(spec.paths['/health'].get?.parameters).toEqual([])

    const stream = 'project:sdk-test'
    await expect(writer.createProject('forbidden')).rejects.toMatchObject({
      statusCode: 403,
      code: 'owner_required',
    })
    expect(await owner.createProject('sdk-test')).toEqual({ id: 'sdk-test' })
    expect(await reader.listProjects()).toEqual(['sdk-test'])
    expect((await writer.capabilities()).features).toContain('sync')
    expect((await owner.listDevices()).map(({ id }) => id)).toEqual([firstGrant.id, secondGrant.id].sort())
    expect(
      await writer.bindProject({ profile: 'fixture', project_id: 'sdk-test', root_hash: '0'.repeat(64) }),
    ).toEqual({ project_id: 'sdk-test' })
    await expect(reader.pull({ stream: 'project:absent' })).rejects.toMatchObject({ statusCode: 404 })

    const conversation = '1'.repeat(64)
    const messages = ['2', '3'].map(
      (digit, seq): HistoryMessage => ({
        id: digit.repeat(64),
        conversation_id: conversation,
        source: 'sdk-test',
        profile: 'fixture',
        native_id: conversation,
        native_key: digit.repeat(64),
        seq,
        role: 'user',
        kind: 'text',
        occurred_at: '2026-01-01T10:00:00.000Z',
        redacted_text: 'Use JSONL for the release notes.',
        origin_type: 'export',
        branch: 'main',
      }),
    )
    const operations: Operation[] = messages.map((payload) => ({
      type: 'message.put',
      op_id: payload.id + ':write',
      entity_id: payload.id,
      base_rev: null,
      payload,
    }))
    const { epoch, barrier, cursor } = await writer.pull({ stream })
    const events = (await reader.events(AbortSignal.timeout(5000)))
      .pipeThrough(new TextDecoderStream())
      .getReader()
    try {
      expect((await events.read()).value).toContain(': connected')
      const pushed = await writer.push({ stream, epoch, barrier, operations })
      expect(pushed.results.map(({ outcome }) => outcome)).toEqual(['applied', 'applied'])
      expect((await events.read()).value).toContain('event: change\ndata: {"stream":"project:sdk-test"}')
    } finally {
      await events.cancel()
    }
    expect((await reader.pull({ stream, epoch, cursor })).events.map(({ entity_id }) => entity_id)).toEqual(
      messages.map(({ id }) => id),
    )
    await expect(reader.pull({ stream, epoch: 'other', cursor })).rejects.toMatchObject({
      statusCode: 409,
      code: 'epoch_mismatch',
    })
    expect((await reader.listConversations(stream)).items).toEqual([
      { conversation_id: conversation, messages: 2 },
    ])
    const firstPage = await reader.listMessages(stream, conversation, { limit: 1 })
    expect(firstPage.items[0].payload).toEqual(messages[0])
    await expect(reader.listMessages(stream, 'other', { cursor: firstPage.cursor! })).rejects.toMatchObject({
      code: 'invalid_cursor',
    })
    expect((await Array.fromAsync(reader.messages(stream, conversation, 1))).map(({ id }) => id)).toEqual(
      messages.map(({ id }) => id),
    )

    const memory = {
      type: 'memory.create',
      op_id: 'note-create',
      entity_id: 'note',
      base_rev: null,
      payload: {
        kind: 'decision',
        body: 'Use JSONL for release notes',
        status: 'unverified',
        evidence: [{ message_id: messages[0].id }],
      },
    } as const satisfies Extract<Operation, { type: 'memory.create' }>
    const created = await writer.remember(stream, memory)
    expectTypeOf(created).toEqualTypeOf<Receipt>()
    expect(created).toMatchObject({ outcome: 'applied', revision: 1 })
    const update = {
      ...memory,
      type: 'memory.update' as const,
      op_id: 'note-update',
      base_rev: 1,
      payload: { ...memory.payload, body: 'Store release notes in JSONL' },
    }
    await expect(writer.request('/v1/memories/note', { stream, ...update }, 'PATCH')).rejects.toMatchObject({
      statusCode: 412,
      code: 'revision_required',
    })
    expect(await writer.update(stream, update)).toMatchObject({ outcome: 'applied', revision: 2 })
    const graph = { stream, branch: 'main' }
    await expect(reader.listGraphNodes(graph)).rejects.toMatchObject({ statusCode: 403 })
    const [node] = (await owner.listGraphNodes(graph)).nodes
    expect(node).toMatchObject({ entity_id: 'note', revision: 2 })
    const linked = await owner.listGraphNeighbors({ ...graph, entity_id: node.entity_id })
    const proof = { ...graph, entity_id: node.entity_id, revision: node.revision, ...linked.node.sources[0] }
    expect(await owner.readGraphEvidence(proof)).toMatchObject({
      id: messages[0].id,
      redacted_text: messages[0].redacted_text,
    })
    await expect(owner.readGraphEvidence({ ...proof, revision: 1 })).rejects.toMatchObject({
      statusCode: 404,
    })
    const variants = await writer.update(stream, {
      ...update,
      op_id: 'note-other',
      payload: { ...memory.payload, body: 'Store release notes in Markdown' },
    })
    expect(variants).toMatchObject({ outcome: 'conflict' })
    const resolution = { op_id: 'note-resolve', base_rev: 2, payload: update.payload }
    await expect(writer.resolveConflict(stream, variants.conflict_id!, resolution)).rejects.toMatchObject({
      statusCode: 403,
    })
    expect(await owner.resolveConflict(stream, variants.conflict_id!, resolution)).toMatchObject({
      outcome: 'applied',
      revision: 4,
    })
    expect((await reader.listMemoryVersions(stream, 'note')).items.map(({ revision }) => revision)).toEqual([
      1, 2, 3, 4,
    ])
    expect((await reader.search(stream, { branch: 'main', query: 'JSONL' })).memories.hits[0].revision).toBe(
      4,
    )

    expect(
      await writer.saveHandoff(stream, {
        type: 'handoff.save',
        op_id: 'save-task',
        entity_id: 'task',
        base_rev: null,
        payload: {
          task_id: 'task',
          branch: 'main',
          goal: 'Export release notes',
          done: [],
          checks: [],
          pending: [],
          failed_attempts: [],
          dirty_paths: [],
          next: 'Try the empty export',
          sources: [messages[0].id],
        },
      }),
    ).toMatchObject({ outcome: 'applied' })
    expect((await reader.listHandoffs(stream, { branch: 'main' }))[0].entity_id).toBe('task')
    const context = await reader.getContext(stream, { branch: 'main' })
    expect(context).toMatchObject({ state: 'resume', delivery: 'prepared' })
    expect((await reader.getContextStatus(stream, context.context_id)).delivery).toBe('sent')
    expect((await owner.getAnalytics(stream)).totals.messages).toBe(2)
    const job = { id: 'sdk-index', stream, branch: 'main' }
    expect((await owner.createJob(job)).id).toBe(job.id)
    expect((await owner.getJob(job.id)).stream).toBe(stream)

    const preview = await reader.previewDeletion(stream, messages[0].id)
    expect(preview.ids).toEqual(expect.arrayContaining([messages[0].id, 'task', 'note']))
    const confirmation = { stream, entity_id: messages[0].id, password, confirmation: preview.confirmation }
    await expect(writer.confirmDeletion(confirmation)).rejects.toMatchObject({ statusCode: 403 })
    expect(await owner.confirmDeletion(confirmation)).toMatchObject({ deleted: 3, rebuilt: [] })
    const tombstones = await reader.pull({ stream })
    expect(tombstones.events.map(({ kind }) => kind)).toEqual(['deleted', 'deleted', 'deleted'])
    expect((await owner.revokeDevice(firstGrant.id)).id).toBe(firstGrant.id)
    await expect(writer.capabilities()).rejects.toMatchObject({ statusCode: 401 })
  } finally {
    await server?.app.close()
    rmSync(home, { recursive: true, force: true })
  }
}, 15000)

it('pages conversation history in the selected branch and continues unscoped legacy requests', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-sdk-branches-'))
  const password = randomUUID()
  let server: Awaited<ReturnType<typeof start>> | undefined
  try {
    await setup(home, password)
    server = await start({ home }, '127.0.0.1', 0)
    const owner = await new Client(server.url).login(password)
    const project = 'branch-history'
    const stream = `project:${project}`
    await owner.createProject(project)
    using db = connect(file(home, project)).db
    const insert = db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)')
    insert.run(stream, 'main-message', 'mixed', 1, 'On main', '{"branch":"main"}')
    insert.run(stream, 'topic-message', 'mixed', 2, 'On topic', '{"branch":"feature/topic"}')
    insert.run(stream, 'legacy-message', 'mixed', 3, 'Shared history', 'null')
    insert.run(
      stream,
      'topic-only-message',
      'topic-only',
      1,
      'Topic only',
      '{"branch":"feature/topic","occurred_at":"2026-01-03T00:00:00.000Z"}',
    )

    const unscoped = await owner.listConversations(stream, { limit: 1 })
    expect(unscoped.items).toEqual([{ conversation_id: 'mixed', messages: 3 }])
    expect((await owner.listConversations(stream, { cursor: unscoped.cursor! })).items).toEqual([
      { conversation_id: 'topic-only', messages: 1 },
    ])
    expect((await owner.listConversations(stream, { branch: 'main' })).items).toEqual([
      { conversation_id: 'mixed', messages: 2 },
    ])
    const topic = await owner.listConversations(stream, { branch: 'feature/topic', limit: 1 })
    expect(topic.items).toEqual([{ conversation_id: 'mixed', messages: 2 }])
    expect(
      (await owner.listConversations(stream, { branch: 'feature/topic', cursor: topic.cursor! })).items,
    ).toEqual([{ conversation_id: 'topic-only', messages: 1 }])
    await expect(
      owner.listConversations(stream, { branch: 'main', cursor: topic.cursor! }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'invalid_cursor' })

    const page = await owner.listMessages(stream, 'mixed', { branch: 'feature/topic', limit: 1 })
    expect(page.items.map(({ id }) => id)).toEqual(['topic-message'])
    await expect(owner.listMessages(stream, 'mixed', { cursor: page.cursor! })).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_cursor',
    })
    expect((await owner.listMessages(stream, 'mixed', { branch: 'main' })).items).toMatchObject([
      { id: 'main-message' },
      { id: 'legacy-message', payload: null },
    ])
    expect((await Array.fromAsync(owner.messages(stream, 'mixed', 1))).map(({ id }) => id)).toEqual([
      'main-message',
      'topic-message',
      'legacy-message',
    ])
    expect(
      (await Array.fromAsync(owner.messages(stream, 'mixed', { branch: 'feature/topic', limit: 1 }))).map(
        ({ id }) => id,
      ),
    ).toEqual(['topic-message', 'legacy-message'])
    expect((await owner.listMessages(stream, 'topic-only', { branch: 'main' })).items).toEqual([])
    await expect(owner.listConversations(stream, { branch: '' })).rejects.toMatchObject({ statusCode: 400 })

    const activity = {
      day: '2026-01-03',
      messages: 1,
      message_id: 'topic-only-message',
      conversation_id: 'topic-only',
    }
    expect((await owner.getAnalytics(stream)).activity).toEqual([activity])
    const withBranches = await owner.request(`/v1/analytics?stream=${stream}&source_branches=1`)
    expect(withBranches.activity).toEqual([{ ...activity, branch: 'feature/topic' }])

    const spec = await owner.getOpenApi()
    expect(spec.paths['/v1/conversations'].get?.parameters).toContainEqual(
      expect.objectContaining({ name: 'branch', in: 'query', required: false }),
    )
    expect(spec.paths['/v1/conversations/{id}/messages'].get?.parameters).toContainEqual(
      expect.objectContaining({ name: 'branch', in: 'query', required: false }),
    )
  } finally {
    await server?.app.close()
    rmSync(home, { recursive: true, force: true })
  }
}, 15000)
