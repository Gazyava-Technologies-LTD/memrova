import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { historySchema, type HistoryMessage, type Accept } from '../../packages/adapters/index.js'
import { hash } from '../../packages/adapters/shared.js'
import type { CodexTurn } from '../../packages/adapters/codex-turns.js'
import { isRecursive } from '../../packages/memory/schema.js'
import { action, type Workspace } from './actions.js'
import { allowed } from '../../packages/adapters/privacy.js'

const ageLimit = 5 * 60_000
function recent(message: HistoryMessage) {
  const age = Date.now() - Date.parse(message.occurred_at)
  return age >= 0 && age <= ageLimit
}

function excerpt(text: string, max: number) {
  const bytes = Buffer.from(text)
  if (bytes.length <= max) return text
  const gap = '\n[…]\n'
  const available = max - Buffer.byteLength(gap)
  // Preserve the opening request and the closing decision or next step.
  // Move both cuts to UTF-8 boundaries and mark the omitted middle.
  let left = Math.floor(available / 2)
  while ((bytes[left] & 0xc0) === 0x80) left--
  let right = bytes.length - (available - left)
  while ((bytes[right] & 0xc0) === 0x80) right++
  return bytes.toString('utf8', 0, left) + gap + bytes.toString('utf8', right)
}

// Require an unbroken chain to an actual user turn. Never guess at a branch,
// stitch together adjacent turns or parse instructions from an assistant reply.
function exchange(db: DatabaseSync, stream: string, message: string) {
  const read = db.prepare('SELECT payload FROM messages WHERE stream=? AND id=?')
  const sources: string[] = []
  let cursor: string | undefined = message
  let reply: HistoryMessage | undefined
  while (cursor && sources.length < 32 && !sources.includes(cursor)) {
    const row = read.get(stream, cursor)
    if (!row) return
    const original: HistoryMessage = historySchema.parse(JSON.parse(String(row.payload)))
    if (
      !original.branch ||
      original.source !== 'claude-code' ||
      original.origin_type !== 'log' ||
      isRecursive(db, stream, original.redacted_text)
    )
      return
    if (!reply) {
      if (original.role !== 'assistant' || original.kind !== 'text' || !recent(original)) return
      reply = original
    }
    if (
      original.conversation_id !== reply.conversation_id ||
      original.branch !== reply.branch ||
      original.profile !== reply.profile
    )
      return
    sources.push(original.id)
    if (original.role === 'user' && original.kind === 'text')
      return { request: original, reply, sources: sources.reverse() }
    cursor = original.parent_id
  }
}

function codexExchange(db: DatabaseSync, stream: string, profile: string, turn: CodexTurn) {
  const read = db.prepare('SELECT payload FROM messages WHERE stream=? AND id=?')
  function original(id: string, role: string, digest: string, kind = 'text') {
    const row = read.get(stream, id)
    if (!row) return
    const value = historySchema.parse(JSON.parse(String(row.payload)))
    if (
      value.source === 'codex' &&
      value.id === id &&
      value.conversation_id === turn.conversation &&
      value.profile === profile &&
      value.origin_type === 'log' &&
      value.role === role &&
      value.kind === kind &&
      value.branch &&
      hash(value.redacted_text) === digest &&
      !isRecursive(db, stream, value.redacted_text)
    )
      return value
  }
  const request = original(turn.user, 'user', turn.userHash)
  const reply = original(turn.reply, 'assistant', turn.replyHash)
  if (!request || !reply || !recent(reply) || turn.commands.length % 2 || turn.commands.length > 16) return
  const chain = [request]
  for (const [index, entry] of turn.commands.entries()) {
    const output = index % 2 === 1
    const tool = original(
      entry.id,
      output ? 'tool' : 'assistant',
      entry.digest,
      output ? 'tool_result' : 'tool_call',
    )
    if (!tool) return
    chain.push(tool)
  }
  chain.push(reply)
  for (const [index, record] of chain.entries()) {
    const previous = chain[index - 1]
    if (
      record.branch !== request.branch ||
      (previous && (previous.seq >= record.seq || previous.occurred_at > record.occurred_at))
    )
      return
  }
  return { request, reply, sources: chain.map((x) => x.id) }
}

// The collector enqueues only opaque IDs and hashes in its checkpoint transaction.
// Git inspection happens later, outside that transaction, on the approved root.
export function recoveryQueue(
  db: DatabaseSync,
  ws: Workspace,
  profile: string,
  store: Accept,
  source: 'codex' | 'claude-code' = 'claude-code',
) {
  const { root, stream } = ws
  const scope = createHash('sha256')
    .update(JSON.stringify(source === 'codex' ? [root, stream, profile, source] : [root, stream, profile]))
    .digest('hex')
  db.exec(`CREATE TABLE IF NOT EXISTS recovery_queue (
    scope TEXT NOT NULL, conversation TEXT NOT NULL, message TEXT NOT NULL,
    PRIMARY KEY(scope,conversation)
  ) STRICT`)
  const pending = db.prepare('SELECT message FROM recovery_queue WHERE scope=? ORDER BY rowid LIMIT 8')
  const remove = db.prepare('DELETE FROM recovery_queue WHERE scope=? AND message=?')
  const add = db.prepare('INSERT OR REPLACE INTO recovery_queue VALUES(?,?,?)')
  const accept: Accept = (m) => {
    if (store(m) === false) return false
    if (
      !ws.private &&
      !ws.paused &&
      source === 'claude-code' &&
      m.source === 'claude-code' &&
      m.profile === profile &&
      m.role === 'assistant' &&
      m.kind === 'text' &&
      m.branch &&
      m.parent_id &&
      recent(m)
    )
      add.run(scope, m.conversation_id, m.id)
    return true
  }
  function codexTurn(turn: CodexTurn) {
    if (source === 'codex' && !ws.private && !ws.paused)
      add.run(scope, turn.conversation, JSON.stringify(turn))
  }
  function flush() {
    const result = { queued: 0, skipped: 0, failed: 0 }
    for (const row of pending.all(scope)) {
      const id = String(row.message)
      try {
        const pair =
          source === 'codex' ? codexExchange(db, stream, profile, JSON.parse(id)) : exchange(db, stream, id)
        if (
          !pair ||
          !allowed({ root, profile, project: stream, privateMode: ws.private, paused: ws.paused }, root, '')
        ) {
          result.skipped++
        } else {
          const { request, reply, sources } = pair
          const entity_id = 'recovery:' + reply.id
          const saved = action(db, ws, 'handoff_save', {
            op_id: entity_id,
            entity_id,
            base_rev: null,
            payload: {
              task_id: 'recovery:' + reply.conversation_id,
              branch: reply.branch,
              goal: excerpt(request.redacted_text, 600),
              done: [excerpt(reply.redacted_text, 1300)],
              checks: [],
              pending: [],
              failed_attempts: [],
              dirty_paths: [],
              next: 'Inspect the original exchange and verify the working tree before continuing.',
              updated_at: reply.occurred_at,
              sources,
            },
          }).result
          if (
            saved &&
            typeof saved === 'object' &&
            'outcome' in saved &&
            ['pending', 'applied', 'duplicate'].includes(String(saved.outcome))
          )
            result.queued++
          else result.skipped++
        }
        remove.run(scope, id)
      } catch (error) {
        if (error instanceof RangeError || (error as Error).name === 'ZodError') {
          remove.run(scope, id)
          result.skipped++
        } else result.failed++
      }
    }
    return result
  }
  return { accept, flush, codexTurn }
}
