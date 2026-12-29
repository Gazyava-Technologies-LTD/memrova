import { join, resolve } from 'node:path'
import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { connect, directory, validProject } from '../../packages/database/index.js'
import { preparedSql } from '../../packages/database/statements.js'
import { initializeCache, enqueueMessage, applyDevice, enqueue } from '../../packages/sync/index.js'
import {
  importExport,
  scanLog,
  scanProfile,
  previewLegacy,
  importLegacy,
  type HistoryMessage,
} from '../../packages/adapters/index.js'

export function scope(project?: string) {
  if (!project || !validProject.test(project)) throw new RangeError('Provide --project ID')
  return 'project:' + project
}
export function cache(home: string, local = false) {
  const { db } = connect(join(directory(home), local ? 'local.db' : 'cache.db'))
  initializeCache(db)
  return db
}
export function writer(db: DatabaseSync, stream: string, local = false) {
  return (input: unknown) => {
    if (local) return applyDevice(db, stream, input, 'local')
    return { outcome: enqueue(db, stream, input) ? 'pending' : 'excluded' }
  }
}
export function sink(db: DatabaseSync, stream: string, local = false) {
  const sql = preparedSql(db)
  return (m: HistoryMessage) => {
    if (!local) return enqueueMessage(db, stream, m)
    const base = sql.get`SELECT revision FROM sync_heads WHERE stream=${stream} AND entity_id=${m.id}`
      ?.revision
    const result = applyDevice(
      db,
      stream,
      { entity_id: m.id, op_id: randomUUID(), base_rev: base ?? null, type: 'message.put', payload: m },
      'local',
    )
    return ['applied', 'duplicate'].includes(result.outcome)
  }
}
export interface ImportArgs {
  project?: string
  profile?: string
  root?: string
  source?: string
  path?: string
  local?: boolean
  consent?: boolean
  paused?: boolean
  private?: boolean
}
export function options(args: ImportArgs) {
  const { source, profile, root, project, path, consent: importExisting, paused } = args
  if (!profile || !root || !project || !path || !source)
    throw new RangeError('Provide --source, --path, --profile, --project and --root')
  scope(project)
  return {
    profile,
    root: resolve(root),
    project,
    path: resolve(path),
    importExisting,
    paused,
    privateMode: args.private,
  }
}
export async function collect(home: string, args: ImportArgs) {
  const input = options(args)
  if (args.source === 'legacy' && !args.consent) return previewLegacy(input.path)
  const db = cache(home, args.local)
  try {
    const accept = sink(db, scope(args.project), args.local)
    if (args.source === 'legacy') return await importLegacy(db, input, accept)
    const { source } = args
    if (
      source === 'generic' ||
      source === 'chatgpt-web' ||
      source === 'claude-web' ||
      source === 'opencode' ||
      source === 'gemini-cli'
    )
      return importExport(db, { ...input, source }, accept)
    if (source !== 'claude-code' && source !== 'codex') throw new RangeError('Unsupported history format')
    const scan = statSync(input.path).isDirectory() ? scanProfile : scanLog
    return scan(db, { ...input, source, rescan: !!args.consent }, accept)
  } finally {
    db.close()
  }
}
