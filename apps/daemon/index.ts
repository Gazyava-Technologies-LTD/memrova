import { recoveryQueue } from './recovery.js'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { normalizeRemote } from '../../packages/memory/index.js'
import { realpathSync } from 'node:fs'
import { cache, scope, options, sink, type ImportArgs } from './cache.js'
import { device, deviceConfig } from './device.js'
import { serve } from './ipc.js'
import { watchProfile, type ProfileReport } from '../../packages/adapters/index.js'
import { watchGeminiProfile } from '../../packages/adapters/gemini-live.js'
import { watchOpenCode, openCodeVersion } from '../../packages/adapters/opencode-live.js'
import { syncLoop, watchChanges } from './events.js'
import { syncWithRequests } from './requested-sync.js'
import { indexPending } from '../../packages/search/index.js'
import { currentBranch } from './actions.js'

export async function daemon(
  home: string,
  args: ImportArgs & { branch?: string; 'auto-checkpoint'?: boolean; 'harness-version'?: string },
) {
  const root = realpathSync(args.root ?? process.cwd())
  const stream = scope(args.project)
  const local = !!args.local
  const automatic = !!args['auto-checkpoint']
  if (
    automatic &&
    ((args.source !== 'claude-code' && args.source !== 'codex') || !args.path || !args.profile)
  )
    throw new RangeError('--auto-checkpoint requires an authorized Claude Code or Codex profile')
  const version = args['harness-version']
  if (args.source === 'opencode' && (!openCodeVersion(version) || args.consent))
    throw new RangeError(
      'Choose --harness-version 1.19.6 or 2.6.7. Use import separately for earlier history.',
    )
  if (args.source === 'gemini-cli' && (version !== '0.74.1' || args.consent))
    throw new RangeError('Choose --harness-version 0.74.1. Use import separately for earlier history.')
  if (args.source !== 'opencode' && args.source !== 'gemini-cli' && version !== undefined)
    throw new RangeError('Daemon --harness-version requires OpenCode or Gemini CLI')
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
  let loop: ReturnType<typeof syncLoop> | undefined
  const wake = () => loop?.wake()
  const server = await serve(home, db, ws, wake).catch((error) => {
    db.close()
    throw error
  })
  let stop: undefined | (() => void)
  let closed = false
  function close() {
    if (closed) return
    closed = true
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, close)
    stop?.()
    loop?.close()
    server.close(() => {
      void Promise.resolve(loop?.done).then(() => db.close())
    })
  }
  async function tick() {
    if (client && binding) {
      await client.request('/v1/bindings', binding)
      binding = undefined
    }
    if (client) await syncWithRequests(db, stream, client)
    const branch = currentBranch(root, ws.branch)
    if (branch) indexPending(db, stream, { branch, device: ws.device })
  }
  try {
    if (args.source || args.path) {
      const { source } = args
      const input = options({ ...args, root })
      const store = sink(db, stream, local)
      const queue =
        automatic && (source === 'claude-code' || source === 'codex')
          ? recoveryQueue(db, ws, input.profile, store, source)
          : undefined
      const onReport = (report: ProfileReport | { unavailable: true }) => {
        if (!('unavailable' in report) && (report.added || report.updated)) wake()
        if (queue && !('unavailable' in report)) {
          const recovery = queue.flush()
          if (recovery.queued) wake()
          if (recovery.failed || recovery.queued || recovery.skipped)
            console.error(JSON.stringify({ recovery }))
        }
        if (
          'unavailable' in report ||
          report.failed ||
          report.blocked ||
          report.errors ||
          (source === 'gemini-cli' && report.partial) ||
          (source === 'opencode' ? report.added || report.updated : report.read)
        )
          console.error(JSON.stringify(report))
      }
      if (source === 'opencode' && openCodeVersion(version)) {
        stop = watchOpenCode(db, { ...input, harnessVersion: version }, store, onReport)
      } else if (source === 'gemini-cli') {
        stop = watchGeminiProfile(db, input, store, onReport)
      } else if (source === 'claude-code' || source === 'codex') {
        stop = watchProfile(
          db,
          { ...input, source, onCodexTurn: source === 'codex' ? queue?.codexTurn : undefined },
          queue?.accept ?? store,
          onReport,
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
      collecting: !!stop,
      automatic: automatic && !ws.private && !ws.paused,
      autostart: false,
    }
  } catch (e) {
    close()
    throw e
  }
}
