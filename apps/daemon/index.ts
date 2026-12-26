import { recoveryQueue } from './recovery.js'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { normalizeRemote } from '../../packages/memory/index.js'
import { realpathSync } from 'node:fs'
import { cache, scope, options, sink, type ImportArgs } from './cache.js'
import { device, deviceConfig } from './device.js'
import { serve } from './ipc.js'
import { watchProfile } from '../../packages/adapters/index.js'
import { sync, retryDelay, SyncError } from '../../packages/sync/index.js'
import { indexPending } from '../../packages/search/index.js'
import { currentBranch } from './actions.js'

export async function daemon(
  home: string,
  args: ImportArgs & { branch?: string; 'auto-checkpoint'?: boolean },
) {
  const root = realpathSync(args.root ?? process.cwd())
  const stream = scope(args.project)
  const local = !!args.local
  const automatic = !!args['auto-checkpoint']
  if (automatic && (args.source !== 'claude-code' || !args.path || !args.profile))
    throw new RangeError('--auto-checkpoint requires an authorized Claude Code profile')
  const client = local ? null : await device(home)
  let binding: Record<string, unknown> | undefined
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
    binding = {
      profile: args.profile ?? 'default',
      project_id: args.project,
      root_hash: createHash('sha256').update(root).digest('hex'),
      remote,
    }
  }
  const ws = {
    root,
    stream,
    local,
    paused: args.paused,
    private: args.private,
    branch: args.branch,
    device: local ? 'local' : deviceConfig(home)?.id,
  }
  const db = cache(home, local)
  const server = await serve(home, db, ws)
  let stop: undefined | (() => void)
  let timer: NodeJS.Timeout | undefined,
    closed = false,
    running = false,
    attempt = 0
  function close() {
    closed = true
    clearTimeout(timer)
    stop?.()
    server.close(() => {
      if (!running) db.close()
    })
  }
  async function tick() {
    if (closed) return
    running = true
    let delay: number | undefined = 1500
    try {
      if (client && binding) {
        await client.request('/v1/bindings', binding)
        binding = undefined
      }
      if (client) await sync(db, stream, client)
      attempt = 0
      const branch = currentBranch(root, ws.branch)
      if (branch) indexPending(db, stream, { branch, device: ws.device })
    } catch (e) {
      const status = e instanceof SyncError ? e.statusCode : 0
      delay = retryDelay(attempt++, status, String((e as { retryAfter?: number }).retryAfter ?? ''))
      console.error(JSON.stringify({ status, retry_ms: delay ?? null }))
    } finally {
      running = false
      if (closed) {
        if (db.isOpen) db.close()
      } else if (delay !== undefined) timer = setTimeout(tick, delay)
    }
  }
  try {
    if (args.source || args.path) {
      const { source } = args
      if (source !== 'claude-code' && source !== 'codex') throw new RangeError('Choose a supported --source')
      const store = sink(db, stream, local)
      const queue = automatic ? recoveryQueue(db, ws, args.profile!, store) : undefined
      stop = watchProfile(db, { ...options({ ...args, root }), source }, queue?.accept ?? store, (report) => {
        if (queue && !('unavailable' in report)) {
          const recovery = queue.flush()
          if (recovery.failed || recovery.queued || recovery.skipped)
            console.error(JSON.stringify({ recovery }))
        }
        if ('unavailable' in report || report.read || report.failed || report.blocked)
          console.error(JSON.stringify(report))
      })
    }
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close)
    void tick()
    return {
      stream,
      local,
      foreground: true,
      collecting: !!stop,
      automatic: automatic && !ws.private && !ws.paused,
      autostart: false,
    }
  } catch (e) {
    close()
    throw e
  }
}
