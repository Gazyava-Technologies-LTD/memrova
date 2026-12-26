import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { action } from '../apps/daemon/actions.js'
import { cache, collect, scope } from '../apps/daemon/cache.js'
import { daemon } from '../apps/daemon/index.js'
import { messageSchema, searchMessages } from '../packages/database/messages.js'
import { Client } from '../packages/sdk/index.js'
import { pull, push, sync, syncSchema } from '../packages/sync/index.js'
import type { Pull, Push } from '../packages/sync/protocol.js'

const project = 'privacy-fixture'
const stream = scope(project)
const endpoint = 'https://memrova-privacy.invalid'
const markers = {
  key: 'syntheticapikeycanary',
  url: 'syntheticurlcredentialcanary',
  privateProject: 'syntheticprivateprojectcanary',
  image: 'syntheticimagecanary',
  document: 'syntheticdocumentcanary',
  paused: 'syntheticpausedcanary',
}
let fixture: string, root: string, home: string, path: string

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-t08-')))
  root = join(fixture, 'project')
  home = join(fixture, 'storage')
  path = join(fixture, 'synthetic.jsonl')
  mkdirSync(root)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(fixture, { recursive: true, force: true })
})

function args() {
  return { source: 'claude-code', profile: 'synthetic', project, root, path, consent: true }
}

function record(uuid: string, content: unknown, cwd = root) {
  return (
    JSON.stringify({
      type: 'user',
      sessionId: 'synthetic-session',
      uuid,
      cwd,
      gitBranch: 'main',
      timestamp: '2026-01-01T10:00:00Z',
      message: { content },
    }) + '\n'
  )
}

function recordsWithExclusions() {
  const privateRoot = join(root, 'private-project')
  mkdirSync(privateRoot)
  writeFileSync(join(root, '.memoryignore'), 'private-project/\n')
  return (
    record('permitted', [
      {
        type: 'text',
        text: `permitted record\napi_key=${markers.key}\nhttps://fixture:${markers.url}@example.invalid`,
      },
      { type: 'image', source: { type: 'base64', data: markers.image } },
      { type: 'document', source: { type: 'url', url: `${endpoint}/${markers.document}` } },
    ]) + record('private', markers.privateProject, privateRoot)
  )
}

function assertNoMarkers(value: unknown) {
  const serialized = JSON.stringify(value)
  for (const marker of Object.values(markers)) expect(serialized).not.toContain(marker)
}

function assertSearch(db: DatabaseSync) {
  expect(searchMessages(db, 'permitted', 10, stream)).toEqual([
    expect.objectContaining({ redacted_text: expect.stringContaining('[REDACTED]') }),
  ])
  for (const marker of Object.values(markers)) expect(searchMessages(db, marker, 10, stream)).toEqual([])
}

function forbidNetwork() {
  return {
    sockets: vi.spyOn(Socket.prototype, 'connect').mockImplementation(() => {
      throw new Error('Unexpected socket connection')
    }),
    fetch: vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected fetch')),
  }
}

it('T08 filters secrets, ignored projects, attachments and paused records before FTS and sync', async () => {
  const { sockets, fetch } = forbidNetwork()
  writeFileSync(path, recordsWithExclusions())
  const first = await collect(home, args())
  expect(first).toMatchObject({ added: 1, excluded: 1, attachmentsSkipped: 2, errors: 0 })
  appendFileSync(path, record('paused', markers.paused))
  const paused = await collect(home, { ...args(), paused: true, consent: false })
  expect(paused).toMatchObject({ added: 0, excluded: 1, errors: 0 })
  const resumed = await collect(home, args())
  expect(resumed).toMatchObject({ added: 0, known: 1, excluded: 2, errors: 0 })
  assertNoMarkers([first, paused, resumed])
  expect(fetch).not.toHaveBeenCalled()

  const db = cache(home)
  const server = new DatabaseSync(':memory:')
  try {
    server.exec(messageSchema + syncSchema)
    assertSearch(db)
    const queued = db.prepare('SELECT operation FROM outbox').all()
    expect(queued).toHaveLength(1)
    assertNoMarkers(queued)

    const requests: { url: string; body: RequestInit['body'] }[] = []
    fetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      requests.push({ url: url.href, body: init?.body })
      expect(url.origin).toBe(endpoint)
      if (url.pathname === '/v1/sync/pull')
        return Response.json(pull(server, Object.fromEntries(url.searchParams) as Pull))
      expect(url.pathname).toBe('/v1/sync/push')
      return Response.json(push(server, 'synthetic-device', JSON.parse(String(init?.body)) as Push))
    })
    expect(await sync(db, stream, new Client(endpoint))).toMatchObject({ applied: 1, pending: 0 })
    expect(requests.filter(({ body }) => body)).toHaveLength(1)
    expect(requests.find(({ body }) => body)?.body).toContain('permitted record')
    assertNoMarkers(requests)
    assertSearch(server)
    expect(sockets).not.toHaveBeenCalled()
  } finally {
    server.close()
    db.close()
  }
})

it.skipIf(!process.getuid)('T08 runs the Local Only daemon without opening network connections', async () => {
  const { sockets, fetch } = forbidNetwork()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const signals = ['SIGINT', 'SIGTERM'] as const
  const before = signals.map((signal) => process.listeners(signal))

  const localProject = join(fixture, 'profile', 'projects', 'synthetic')
  mkdirSync(localProject, { recursive: true })
  writeFileSync(join(localProject, 'session.jsonl'), recordsWithExclusions())
  writeFileSync(path, record('linked', 'linkedcachecanary'))
  await collect(home, args())
  writeFileSync(
    join(home, 'device.json'),
    JSON.stringify({ url: endpoint, id: '00000000-0000-4000-8000-000000000001' }),
  )

  try {
    expect(
      await daemon(home, { ...args(), path: join(fixture, 'profile'), local: true, branch: 'main' }),
    ).toMatchObject({ stream, local: true, collecting: true })
    await vi.advanceTimersByTimeAsync(1500)
    const db = cache(home, true)
    try {
      const workspace = { root, stream, local: true, branch: 'main' }
      expect(action(db, workspace, 'search_chats', { query: 'permitted' })).toMatchObject({
        local: true,
        last_pull: null,
        pending: 0,
        result: [expect.objectContaining({ redacted_text: expect.stringContaining('[REDACTED]') })],
      })
      assertSearch(db)
      expect(searchMessages(db, 'linkedcachecanary', 10, stream)).toEqual([])
      expect(db.prepare('SELECT * FROM outbox').all()).toEqual([])
      expect(log).toHaveBeenCalled()
      assertNoMarkers(log.mock.calls)
      expect(fetch).not.toHaveBeenCalled()
      expect(sockets).not.toHaveBeenCalled()
    } finally {
      db.close()
    }
  } finally {
    for (const [index, signal] of signals.entries()) {
      for (const listener of process.listeners(signal).filter((entry) => !before[index].includes(entry))) {
        process.removeListener(signal, listener)
        if (signal === 'SIGTERM') listener(signal)
      }
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
})

it('T08 keeps a record started during a pause excluded from a consented historical rescan', async () => {
  const { sockets, fetch } = forbidNetwork()
  const partial = record('partial-pause', markers.paused)
  writeFileSync(path, record('before-pause', 'earlier record'))
  expect(await collect(home, { ...args(), local: true })).toMatchObject({ added: 1 })
  appendFileSync(path, partial.slice(0, -2))
  expect(await collect(home, { ...args(), local: true, paused: true, consent: false })).toMatchObject({
    added: 0,
    stopped: 'partial_line',
  })
  expect(await collect(home, { ...args(), local: true })).toMatchObject({
    added: 0,
    known: 1,
    stopped: 'partial_line',
  })
  appendFileSync(path, partial.slice(-2) + record('after-pause', 'permitted after resume'))
  const resumed = await collect(home, { ...args(), local: true })
  const db = cache(home, true)
  try {
    expect(searchMessages(db, 'permitted', 10, stream)).toHaveLength(1)
    expect(searchMessages(db, markers.paused, 10, stream)).toEqual([])
    expect(resumed).toMatchObject({ added: 1, known: 1, excluded: 1, errors: 0 })
    assertNoMarkers(resumed)
    expect(fetch).not.toHaveBeenCalled()
    expect(sockets).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

it.each(['private', 'paused'])('T08 rejects MCP and CLI writes while %s', (mode) => {
  const db = cache(home)
  try {
    const ws = { root, stream, local: false, branch: 'main', [mode]: true }
    const payload = {
      body: markers.paused,
      kind: 'fact',
      status: 'unverified',
      evidence: [{ message_id: 'source' }],
    }
    for (const name of ['memory_remember', 'memory_update', 'handoff_save'] as const) {
      expect(() => action(db, ws, name, { entity_id: 'new', op_id: mode, payload })).toThrow(
        'Collection disabled',
      )
    }
    expect(db.prepare('SELECT * FROM outbox').all()).toEqual([])
  } finally {
    db.close()
  }
})
