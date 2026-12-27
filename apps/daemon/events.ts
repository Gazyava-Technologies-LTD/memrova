import { SyncError, retryDelay } from '../../packages/sync/index.js'
import { ApiError, type Client } from '../../packages/sdk/index.js'

function retry(error: unknown, attempt: number) {
  const status = error instanceof SyncError ? error.statusCode : 0
  const after = error instanceof ApiError && error.retryAfter > 0 ? String(error.retryAfter) : undefined
  return { status, delay: retryDelay(attempt, status, after) }
}

// Node timers greater than INT_MAX otherwise fire after one millisecond.
async function wait(ms: number, signal: AbortSignal) {
  const maximum = 2 ** 31 - 1
  while (ms > 0 && !signal.aborted) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, Math.min(ms, maximum))
      function finish() {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      signal.addEventListener('abort', finish, { once: true })
    })
    ms -= maximum
  }
}

// Only the server's small change frames are hints. No cursor, content or ACK is
// ever accepted from SSE. Drop an interrupted frame when its connection ends.
export async function readChanges(
  body: ReadableStream<Uint8Array>,
  stream: string,
  wake: () => void,
  signal: AbortSignal,
  onConnected?: () => void,
) {
  const reader = body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  let idle: NodeJS.Timeout | undefined
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (!signal.aborted) {
      idle = setTimeout(cancel, 45000)
      const { done, value } = await reader.read()
      clearTimeout(idle)
      if (done || signal.aborted) break
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()!
      if (buffer.length > 4096) throw new RangeError('Oversized event')
      for (const frame of frames) {
        if (frame.length > 4096) throw new RangeError('Oversized event')
        if (frame === ': connected') {
          onConnected?.()
          onConnected = undefined
          continue
        }
        if (/^event: sync\r?\ndata: \{\}$/.test(frame)) {
          wake()
          continue
        }
        const match = /^event: ?change\r?\ndata: ?([^\r\n]+)$/.exec(frame)
        if (!match) continue
        let payload
        try {
          payload = JSON.parse(match[1])
        } catch {
          continue
        }
        if (payload?.stream === stream) wake()
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    clearTimeout(idle)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function watchChanges(
  client: Pick<Client, 'events'>,
  stream: string,
  wake: () => void,
  signal: AbortSignal,
  setConnected?: (active: boolean) => void,
) {
  let attempt = 0
  while (!signal.aborted) {
    let fault: unknown
    const start = Date.now()
    try {
      await readChanges(await client.events(signal), stream, wake, signal, () => setConnected?.(true))
    } catch (error) {
      fault = error
    } finally {
      if (!signal.aborted) setConnected?.(false)
    }
    if (signal.aborted) return
    if (Date.now() - start >= 30000) attempt = 0
    const { delay } = retry(fault, attempt++)
    if (delay === undefined) return
    await wait(delay, signal)
  }
}

// Keep a single sync in flight. One additional run is enough for any number of
// notifications received mid-pull. A wake must never shorten server backoff.
export function syncLoop(run: () => Promise<void>, report: (status: number, delay?: number) => void) {
  const stop = new AbortController()
  let connected = false
  let pending = false
  let polling: AbortController | undefined
  function wake() {
    pending = true
    polling?.abort()
  }
  function setConnected(active: boolean) {
    if (connected === active) return
    connected = active
    // Reconcile changes missed while connecting or losing the event stream.
    wake()
  }
  async function loop() {
    let attempt = 0
    while (!stop.signal.aborted) {
      pending = false
      try {
        await run()
        attempt = 0
      } catch (error) {
        const { status, delay } = retry(error, attempt++)
        report(status, delay)
        if (delay === undefined) {
          stop.abort()
          return
        }
        await wait(delay, stop.signal)
        continue
      }
      if (!pending && !stop.signal.aborted) {
        polling = new AbortController()
        await wait(connected ? 10000 : 1500, AbortSignal.any([stop.signal, polling.signal]))
        polling = undefined
      }
    }
  }
  return { wake, setConnected, signal: stop.signal, close: () => stop.abort(), done: loop() }
}
