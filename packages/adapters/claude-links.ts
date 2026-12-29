import type { DatabaseSync } from 'node:sqlite'
import { hash, type ImportOptions } from './shared.js'
import { allowed } from './privacy.js'

type Record = { [key: string]: unknown }
type Link = { scope: string; leaf: string; message: string; depth: number }

const metadata = new Set([
  'environment',
  'model',
  'session_context',
  'date',
  'prompt_snapshot',
  'deferred_tools_delta',
  'mcp_instructions_delta',
  'instructions',
  'credential_org',
  'remote_session_change',
  'deferred_tools_record',
  'silent_turn_reminder',
])

// Claude Code 2.1.358 may parent a response to a series of non-message
// attachments. Keep just the last accepted message and the current leaf as
// digests, in the same transaction as the file cursor. Never copy a blob.
export function claudeLinks(db: DatabaseSync, options: ImportOptions, file: string, resume: boolean) {
  db.exec(`CREATE TABLE IF NOT EXISTS import_claude_links (
    file TEXT PRIMARY KEY, scope TEXT NOT NULL, leaf TEXT NOT NULL,
    message TEXT NOT NULL, depth INTEGER NOT NULL
  ) STRICT`)
  let last = (resume ? db.prepare('SELECT * FROM import_claude_links WHERE file=?').get(file) : undefined) as
    | Link
    | undefined
  function save(link?: Link) {
    last = link
    if (link)
      db.prepare('INSERT OR REPLACE INTO import_claude_links VALUES (?,?,?,?,?)').run(
        file,
        link.scope,
        link.leaf,
        link.message,
        link.depth,
      )
    else db.prepare('DELETE FROM import_claude_links WHERE file=?').run(file)
  }
  function scope(value: Record) {
    const { version, sessionId, cwd, gitBranch, uuid } = value
    if (
      version !== '2.1.358' ||
      typeof sessionId !== 'string' ||
      typeof cwd !== 'string' ||
      typeof gitBranch !== 'string' ||
      !gitBranch ||
      typeof uuid !== 'string' ||
      !uuid
    )
      return
    return hash(version, sessionId, cwd, gitBranch)
  }
  function parent(value: Record) {
    if (
      last &&
      typeof value.parentUuid === 'string' &&
      scope(value) === last.scope &&
      hash(value.parentUuid) === last.leaf
    )
      return last.message
  }
  function attachment(value: Record, opaque = false) {
    const message = parent(value)
    const type = (value.attachment as Record | undefined)?.type
    if (
      !message ||
      !last ||
      last.depth >= 32 ||
      (!opaque && (typeof type !== 'string' || !metadata.has(type))) ||
      !allowed(options, String(value.cwd), String(value.sessionId))
    )
      return save()
    save({ ...last, leaf: hash(value.uuid), depth: last.depth + 1 })
  }
  function accepted(value: Record, id?: string | void) {
    const key = scope(value)
    if (!key || !id) return save()
    save({ scope: key, leaf: hash(value.uuid), message: id, depth: 0 })
  }
  return { parent, attachment, accepted, clear: () => save() }
}
