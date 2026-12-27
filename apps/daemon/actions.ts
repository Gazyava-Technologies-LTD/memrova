import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { tools, type Tool } from '../../packages/mcp/tools.js'
import { searchMessages } from '../../packages/database/messages.js'
import { previewDeletion, queueStatus } from '../../packages/sync/index.js'
import {
  localConcepts,
  getMemory,
  searchMemories,
  getHandoffs,
  inspectLocalContext,
  prepareContext,
} from '../../packages/memory/index.js'
import { allowed, redact } from '../../packages/adapters/privacy.js'
import { writer } from './cache.js'

export interface CollectorStatus {
  index: number
  source: string
  automatic: boolean
  state: 'ready' | 'scanning' | 'partial' | 'blocked' | 'unavailable' | 'suppressed'
  added: number
  updated: number
  last_scan?: string
}
export interface Workspace {
  collectors?: CollectorStatus[]
  root: string
  stream: string
  local: boolean
  branch?: string
  device?: string
  private?: boolean
  paused?: boolean
}
export type LocalAction = Tool | 'context_hook' | 'context_inspect' | 'collector_status'
const inspection = z.strictObject({ id: z.uuid().optional(), local: z.literal(true).optional() })
function git(root: string, ...args: string[]) {
  try {
    return execFileSync('git', ['-C', root, '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).replace(/\r?\n$/, '')
  } catch {
    return undefined
  }
}
export function currentBranch(root: string, fallback?: string) {
  const branch = git(root, 'symbolic-ref', '--short', 'HEAD')
  if (branch || git(root, 'rev-parse', '--git-dir')) return branch
  return fallback
}
function permittedFile(root: string, path: string) {
  return (
    path.length <= 512 &&
    !/(^|\/)(?:\.|id_rsa)|[\\:\x00-\x1f]|\.(?:pem|key|db|env)$/i.test(path) &&
    redact(path) === path &&
    allowed({ root, project: 'workspace', profile: 'workspace' }, resolve(root, path), '', true)
  )
}
function dirtyPaths(root: string, reported: string[]) {
  const paths = new Set(reported.filter((p) => permittedFile(root, p)))
  const top = git(root, 'rev-parse', '--show-toplevel')
  if (!top) return [...paths]
  const subdir = relative(top, root)
  if (isAbsolute(subdir) || subdir === '..' || subdir.startsWith('..' + sep)) return [...paths]
  const prefix = subdir ? subdir.split(sep).join('/') + '/' : ''
  const changed = git(
    root,
    'status',
    '--porcelain=v1',
    '--no-renames',
    '--ignore-submodules=all',
    '--untracked-files=all',
    '-z',
    '--',
    '.',
  )
  for (const record of changed?.split('\0') ?? []) {
    if (!record || paths.size >= 128) break
    // Porcelain v1 reports worktree-relative paths even with a scoped pathspec.
    const path = record.slice(3)
    if (!path.startsWith(prefix)) continue
    const localPath = path.slice(prefix.length)
    if (permittedFile(root, localPath)) paths.add(localPath)
  }
  return [...paths]
}
function snapshot(root: string, paths: string[]) {
  const files: Record<string, string> = Object.create(null)
  for (const path of paths) {
    const full = resolve(root, path)
    try {
      if (!permittedFile(root, path)) continue
      if (full !== realpathSync(full) || full !== join(root, path)) continue
      const st = lstatSync(full)
      if (!st.isFile() || st.size > 4 * 1024 * 1024) continue
      files[path] = createHash('sha256').update(readFileSync(full)).digest('hex')
    } catch {
      /* Absent files cannot be confirmed on this device. */
    }
  }
  return files
}
export function action(db: DatabaseSync, ws: Workspace, name: LocalAction, input: unknown) {
  const { root, stream, local, device } = ws
  if (name === 'collector_status') {
    const check = z.strictObject({ local: z.literal(true).optional() }).parse(input)
    if (check.local && !local) throw new RangeError('Expected a Local Only daemon')
    return { stream, local, result: { collectors: ws.collectors ?? [] } }
  }
  if (name !== 'context_hook' && name !== 'context_inspect' && !Object.hasOwn(tools, name))
    throw new RangeError('Unsupported tool')
  if (
    ['memory_remember', 'memory_update', 'handoff_save', 'context_hook'].includes(name) &&
    (ws.private || ws.paused || !allowed({ root, project: stream, profile: 'workspace' }, root, ''))
  )
    throw new RangeError('Collection disabled')
  const branch = currentBranch(root, ws.branch)
  if (!branch) throw new RangeError('No current branch. Provide --branch for a non-Git project.')
  const head = git(root, 'rev-parse', '--verify', 'HEAD')
  const scope = { branch, head, device }
  const logScope = () => ({
    workspace: createHash('sha256').update(root).digest('hex'),
    branch,
    local,
    device,
  })
  const save = writer(db, stream, local)
  const result = (() => {
    switch (name) {
      case 'search_chats': {
        const { query, limit } = tools[name].parse(input)
        return searchMessages(db, query, limit, stream, branch).map((r) => JSON.parse(String(r.payload)))
      }
      case 'read_chat': {
        const { conversation_id, limit, offset } = tools[name].parse(input)
        return db
          .prepare(
            `SELECT payload FROM messages WHERE stream=? AND conversation_id=?
              AND (nullif(payload->>'branch','') IS NULL OR payload->>'branch'=?)
              ORDER BY seq,id LIMIT ? OFFSET ?`,
          )
          .all(stream, conversation_id, branch, limit, offset)
          .map((r) => JSON.parse(String(r.payload)))
      }
      case 'query_chats': {
        const { role = null, source = null, message_id = null, limit } = tools[name].parse(input)
        return db
          .prepare(
            `SELECT payload FROM messages WHERE stream=? AND (nullif(payload->>'branch','') IS NULL OR payload->>'branch'=?) AND (? IS NULL OR payload->>'role'=?)
     AND (? IS NULL OR payload->>'source'=?) AND (? IS NULL OR id=?) ORDER BY payload->>'occurred_at' DESC,id LIMIT ?`,
          )
          .all(stream, branch, role, role, source, source, message_id, message_id, limit)
          .map((r) => JSON.parse(String(r.payload)))
      }
      case 'memory_get':
        return getMemory(db, stream, tools[name].parse(input).id, scope) ?? null
      case 'memory_search':
        return searchMemories(db, stream, { ...scope, ...tools[name].parse(input) }, localConcepts)
      case 'memory_remember':
      case 'memory_update': {
        const op = tools[name].parse(input)
        if (op.payload.branch && op.payload.branch !== branch) throw new RangeError('Branch mismatch')
        if (
          op.payload.locked ||
          op.payload.pinned ||
          op.payload.verification ||
          !['unverified', 'inferred', 'outdated'].includes(op.payload.status)
        )
          throw new RangeError('Untrusted claim')
        return save({
          base_rev: null,
          ...op,
          payload: { ...op.payload, branch },
          type: name === 'memory_remember' ? 'memory.create' : 'memory.update',
        })
      }
      case 'handoff_save': {
        const op = tools[name].parse(input)
        if (op.payload.branch !== branch) throw new RangeError('Branch mismatch')
        const dirty_paths = dirtyPaths(root, op.payload.dirty_paths)
        return save({
          ...op,
          type: 'handoff.save',
          payload: { ...op.payload, head, dirty_paths, dirty_hashes: snapshot(root, dirty_paths) },
        })
      }
      case 'handoff_get':
        return getHandoffs(db, stream, { ...scope, ...tools[name].parse(input) })
      case 'context_get':
      case 'context_hook': {
        const options = { ...scope, ...tools.context_get.parse(input) }
        const handoffs = getHandoffs(db, stream, options)
        const files = handoffs.length === 1 ? snapshot(root, handoffs[0].payload.dirty_paths) : {}
        const origin = name === 'context_hook' ? 'hook' : 'request'
        return prepareContext(db, stream, { ...options, files }, localConcepts, { ...logScope(), origin })
      }
      case 'context_inspect': {
        const options = inspection.parse(input)
        if (options.local && !local) throw new RangeError('Expected a Local Only daemon')
        const report = inspectLocalContext(db, stream, logScope(), options.id)
        if (options.id && !report) throw new RangeError('Context report not found in the current scope')
        return report ?? null
      }
      case 'memory_forget_preview':
        return { local_preview: previewDeletion(db, stream, tools[name].parse(input).id) }
    }
  })()
  const last = db.prepare('SELECT synced_at FROM sync_cursors WHERE stream=?').get(stream)
  return { stream, branch, local, last_pull: last?.synced_at ?? null, ...queueStatus(db, stream), result }
}
