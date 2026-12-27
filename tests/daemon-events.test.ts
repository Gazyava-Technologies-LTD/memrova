import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'
import { readChanges, syncLoop, watchChanges } from '../apps/daemon/events.js'

import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, Client } from '../packages/sdk/index.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('preserves a Retry-After HTTP date as a positive delay in seconds', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response('{}', {
        status: 429,
        headers: { 'Retry-After': 'Thu, 01 Jan 2026 10:00:45 GMT' },
      }),
  )
  await expect(new Client('http://127.0.0.1').events()).rejects.toMatchObject({
    statusCode: 429,
    retryAfter: 45,
  })
})

const stream = 'project:demo'
const change = 'event: change\ndata: {"stream":"project:demo"}\n\n'

function response(...chunks: string[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
      controller.close()
    },
  })
}

it('only wakes for complete change frames for the active stream, including split CRLF', async () => {
  const wake = vi.fn()
  const controller = new AbortController()
  const body = response(
    ': connected\n\n',
    'event: change\r',
    '\ndata: {"stream":"pro',
    'ject:demo"}\r\n\r',
    '\n',
    ': heartbeat\n\n',
    change.replace('demo', 'demo-not-ours'),
    change.replace('change', 'other'),
    'event: change\ndata: {\n\n',
    change,
    change.trimEnd(),
  )
  await readChanges(body, stream, wake, controller.signal)
  expect(wake).toHaveBeenCalledTimes(2)
  await expect(readChanges(response('x'.repeat(4097)), stream, wake, controller.signal)).rejects.toThrow(
    'Oversized',
  )
  const cancel = vi.fn()
  const idle = readChanges(new ReadableStream({ cancel }), stream, wake, controller.signal)
  controller.abort()
  await idle
  expect(cancel).toHaveBeenCalledOnce()
  expect(wake).toHaveBeenCalledTimes(2)
})

it('accepts a targeted sync wake only as a complete empty hint', async () => {
  const wake = vi.fn()
  const controller = new AbortController()
  await readChanges(
    response(
      'event: sync\ndata: {"extra":1}\n\n',
      'event: sync\r\n',
      'data: {}\r\n\r\n',
      'event: sync\ndata: {}',
    ),
    stream,
    wake,
    controller.signal,
  )
  expect(wake).toHaveBeenCalledOnce()
})

it('coalesces wakes, retains fallback polling and obeys Retry-After even during local writes', async () => {
  vi.useFakeTimers()
  const release = Promise.withResolvers<void>()
  const run = vi
    .fn<() => Promise<void>>()
    .mockReturnValueOnce(release.promise)
    .mockRejectedValueOnce(new ApiError(429, 'rate_limited', undefined, true, 3))
    .mockResolvedValue(undefined)
  const report = vi.fn()
  const loop = syncLoop(run, report)
  try {
    for (let i = 0; i < 20; i++) loop.wake()
    expect(run).toHaveBeenCalledOnce()
    release.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenCalledWith(429, 3000)
    loop.wake()
    await vi.advanceTimersByTimeAsync(2999)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1500)
    expect(run).toHaveBeenCalledTimes(4)
    loop.wake()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(5)
  } finally {
    loop.close()
    await loop.done
  }
  expect(loop.signal.aborted).toBe(true)
})

it('reconnects after loss without stitching partial frames, then stops on a permanent denial', async () => {
  vi.useFakeTimers()
  const events = vi
    .fn()
    .mockResolvedValueOnce(response(change.trimEnd()))
    .mockResolvedValueOnce(response('\n\n', change))
    .mockRejectedValue(new ApiError(401, 'unauthorized', undefined, false, 0))
  const wake = vi.fn()
  const controller = new AbortController()
  const watching = watchChanges({ events }, stream, wake, controller.signal)
  await vi.advanceTimersByTimeAsync(20000)
  controller.abort()
  await watching
  expect(events).toHaveBeenCalledTimes(3)
  expect(wake).toHaveBeenCalledOnce()
  const denied = vi.fn().mockRejectedValue(new ApiError(403, 'forbidden', undefined, false, 0))
  const loop = syncLoop(denied, vi.fn())
  await loop.done
  loop.wake()
  expect(loop.signal.aborted).toBe(true)
  expect(denied).toHaveBeenCalledOnce()
})

it('receives a real device change hint, pulls the committed revision and handles revocation', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-events-'))
  const controller = new AbortController()
  let server: Awaited<ReturnType<typeof start>> | undefined
  try {
    const password = randomUUID()
    await setup(home, password)
    server = await start({ home }, '127.0.0.1', 0)
    const anon = new Client(server.url)
    const owner = await anon.login(password)
    await owner.createProject('demo')
    const grant = await anon.claim('Reader', (await owner.issuePairing()).code)
    const reader = new Client(server.url, grant.token)
    const writer = new Client(
      server.url,
      (await anon.claim('Writer', (await owner.issuePairing()).code)).token,
    )
    const { epoch, barrier, cursor } = await reader.pull({ stream })
    const received = Promise.withResolvers<void>()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    const watching = readChanges(await reader.events(signal), stream, received.resolve, signal)
    const id = 'a'.repeat(64)
    const payload = {
      id,
      native_key: id,
      conversation_id: id,
      native_id: id,
      profile: 'fixture',
      seq: 1,
      source: 'fixture',
      role: 'user',
      kind: 'text',
      origin_type: 'export',
      branch: 'main',
      occurred_at: new Date().toISOString(),
      redacted_text: 'Synthetic event',
    } as const
    await writer.push({
      stream,
      epoch,
      barrier,
      operations: [
        {
          op_id: 'fixture',
          entity_id: id,
          base_rev: null,
          type: 'message.put',
          payload,
        },
      ],
    })
    await Promise.race([
      received.promise,
      watching.then(() => {
        throw Error('Missing notification')
      }),
    ])
    expect((await reader.pull({ stream, epoch, cursor })).events).toMatchObject([{ entity_id: id }])
    await owner.revokeDevice(grant.id)
    await watching
    expect(signal.aborted).toBe(false)
    await expect(reader.events()).rejects.toMatchObject({ statusCode: 401 })
  } finally {
    controller.abort()
    await server?.app.close()
    rmSync(home, { force: true, recursive: true })
  }
}, 15000)

it('reduces idle polling only after a complete greeting and resumes fast polls on disconnect', async () => {
  vi.useFakeTimers()
  const run = vi.fn().mockResolvedValue(undefined)
  const loop = syncLoop(run, vi.fn())
  let feed!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      feed = controller
    },
  })
  const send = (part: string) => feed.enqueue(new TextEncoder().encode(part))
  const events = vi
    .fn()
    .mockResolvedValueOnce(body)
    .mockRejectedValue(new ApiError(403, 'denied', undefined, false, 0))
  const watching = watchChanges({ events }, stream, loop.wake, loop.signal, loop.setConnected)
  try {
    send(': heartbeat\n\n: connected\r\n')
    await vi.advanceTimersByTimeAsync(1500)
    expect(run).toHaveBeenCalledTimes(2)
    send('\r\n')
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(3)
    send(': connected\n\n: heartbeat\n\n')
    await vi.advanceTimersByTimeAsync(9999)
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(4)
    send(change)
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(5)
    feed.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(1500)
    expect(run).toHaveBeenCalledTimes(7)
  } finally {
    loop.close()
    await Promise.all([loop.done, watching])
  }
})
