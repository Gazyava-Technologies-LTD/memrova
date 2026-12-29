import { recoveryQueue } from './recovery.js'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { normalizeRemote } from '../../packages/memory/index.js'
import { realpathSync } from 'node:fs'
import { cache, scope, options, sink } from './cache.js'
import { device, deviceConfig } from './device.js'
import { serve } from './ipc.js'
import { watchProfile, type WatchReport } from '../../packages/adapters/index.js'
import { watchGeminiProfile } from '../../packages/adapters/gemini-live.js'
import { watchOpenCode, openCodeVersion } from '../../packages/adapters/opencode-live.js'
import { syncLoop, watchChanges } from './events.js'
import { syncWithRequests } from './requested-sync.js'
import { indexPending } from '../../packages/search/index.js'
import { ensureMemoryTables } from '../../packages/search/schema.js'
import { currentBranch, type CollectorStatus } from './actions.js'
import { selections, type DaemonArgs } from './sources.js'

export async function daemon(home: string, args: DaemonArgs) {
  const root = realpathSync(args.root ?? process.cwd())
  const stream = scope(args.project)
  const local = !!args.local
  const selected = selections(args)
  const automatic = selected.some((item) => item.automatic)
  const collectors: CollectorStatus[] = []
  const client = local ? null : await device(home)
  const bindings: Record<string, unknown>[] = []
  if (client) {
    let raw: string | undefined
    try {
      raw = execFileSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2000,
      })
    } catch {
      /* Non-Git projects retain an explicit local binding. */
    }
    const normalized = raw && normalizeRemote(raw)
    const remote = normalized ? 'https://' + normalized : undefined
    for (const profile of selected.length
      ? selected.map((item) => item.profile)
      : [args.profile ?? 'default'])
      bindings.push({
        profile,
        project_id: args.project,
        root_hash: createHash('sha256').update(root).digest('hex'),
        remote,
      })
  }
  const ws = {
    collectors,
    root,
    stream,
    local,
    paused: args.paused,
    private: args.private,
    branch: args.branch,
    device: local ? 'local' : deviceConfig(home)?.id,
  }
  const db = cache(home, local)
  let loop: ReturnType<typeof syncLoop> | undefined
  const wake = () => loop?.wake()
  const server = await serve(home, db, ws, wake).catch((error) => {
    db.close()
    throw error
  })
  const stops: (() => void)[] = []
  let closed = false
  function close() {
    if (closed) return
    closed = true
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, close)
    for (const stop of stops) stop()
    loop?.close()
    server.close(() => {
      void Promise.resolve(loop?.done).then(() => db.close())
    })
  }
  async function tick() {
    while (client && bindings.length) {
      await client.request('/v1/bindings', bindings[0])
      bindings.shift()
    }
    if (client) await syncWithRequests(db, stream, client)
    if (hasMemory.get(stream)) {
      const branch = currentBranch(root, ws.branch)
      if (branch) indexPending(db, stream, { branch, device: ws.device })
    }
  }
  // Avoid launching Git when there is no memory to embed. IPC requests
  // still resolve the current checkout independently, including after a switch.
  let hasMemory: ReturnType<typeof db.prepare>
  try {
    ensureMemoryTables(db)
    hasMemory = db.prepare('SELECT 1 FROM memory_index WHERE stream=? LIMIT 1')
    for (const [index, selection] of selected.entries()) {
      const { source, version, profile, path, automatic } = selection
      const input = options({ ...args, source, profile, path, root })
      const status: CollectorStatus = {
        index: index + 1,
        source,
        state: 'unavailable',
        automatic: automatic && !ws.private && !ws.paused,
        added: 0,
        updated: 0,
      }
      collectors.push(status)
      const identify = args.sources ? { index: index + 1, source } : {}
      const store = sink(db, stream, local)
      const queue =
        automatic && (source === 'claude-code' || source === 'codex')
          ? recoveryQueue(db, ws, input.profile, store, source)
          : undefined
      const onReport = (report: WatchReport) => {
        if ('scanning' in report) {
          status.state = ws.private || ws.paused ? 'suppressed' : 'scanning'
          return
        }
        status.last_scan = new Date().toISOString()
        status.state =
          ws.private || ws.paused
            ? 'suppressed'
            : 'unavailable' in report || report.failed
              ? 'unavailable'
              : report.blocked || report.errors
                ? 'blocked'
                : report.partial
                  ? 'partial'
                  : 'ready'
        status.added += report.added ?? 0
        status.updated += report.updated ?? 0
        if (report.added || report.updated) wake()
        if (queue && !('unavailable' in report)) {
          const recovery = queue.flush()
          if (recovery.queued) wake()
          if (recovery.failed || recovery.queued || recovery.skipped)
            console.error(JSON.stringify({ ...identify, recovery }))
        }
        if (
          'unavailable' in report ||
          report.failed ||
          report.blocked ||
          report.errors ||
          (source === 'gemini-cli' && report.partial) ||
          (source === 'opencode' ? report.added || report.updated : report.read)
        )
          console.error(JSON.stringify({ ...identify, ...report }))
      }
      if (source === 'opencode' && openCodeVersion(version)) {
        stops.push(watchOpenCode(db, { ...input, harnessVersion: version }, store, onReport))
      } else if (source === 'gemini-cli') {
        stops.push(watchGeminiProfile(db, input, store, onReport))
      } else if (source === 'claude-code' || source === 'codex') {
        stops.push(
          watchProfile(
            db,
            { ...input, source, onCodexTurn: source === 'codex' ? queue?.codexTurn : undefined },
            queue?.accept ?? store,
            onReport,
            1500,
            !!args.sources,
          ),
        )
      } else throw new RangeError('Choose a supported --source')
    }
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close)
    loop = syncLoop(tick, (status, delay) => {
      console.error(JSON.stringify({ status, retry_ms: delay ?? null }))
    })
    if (client) void watchChanges(client, stream, wake, loop.signal, loop.setConnected)
    return {
      stream,
      local,
      foreground: true,
      collecting: stops.length > 0,
      ...(args.sources ? { collectors } : {}),
      automatic: automatic && !ws.private && !ws.paused,
      autostart: false,
    }
  } catch (e) {
    close()
    throw e
  }
}
