import type { DatabaseSync } from 'node:sqlite'
import { conversationPageRequest, type StorageHistoryPoint } from '../../packages/core/http.js'

export function analytics(
  db: DatabaseSync,
  stream: string,
  storage: StorageHistoryPoint[] | null = null,
  sourceBranches = false,
) {
  const totals = db
    .prepare(
      `SELECT count(*) messages, count(DISTINCT conversation_id) conversations,
    count(*) FILTER (WHERE payload->>'kind'='tool_call') tool_calls,
    count(*) FILTER (WHERE payload->>'kind'='tool_result') tool_results,
    count(*) FILTER (WHERE date(payload->>'occurred_at') IS NULL) undated_messages
    FROM messages WHERE stream=?`,
    )
    .get(stream)!
  const breakdown = db.prepare(`SELECT name, count(*) messages FROM (
    SELECT CASE WHEN json_type(payload, ?)='text' THEN nullif(trim(json_extract(payload, ?)), '') END name
    FROM messages WHERE stream=?
  ) GROUP BY name ORDER BY name IS NOT NULL, messages DESC, name LIMIT 12`)
  const activity = db
    .prepare(
      `WITH days AS (
    SELECT date(payload->>'occurred_at') day, count(*) messages, min(id) message_id
    FROM messages WHERE stream=? GROUP BY day HAVING day IS NOT NULL ORDER BY day DESC LIMIT 30
  ) SELECT day, days.messages, message_id, conversation_id,
    CASE WHEN ? THEN messages.payload->>'branch' END AS source_branch FROM days
    JOIN messages ON messages.stream=? AND messages.id=days.message_id ORDER BY day DESC`,
    )
    .all(stream, Number(sourceBranches), stream)
    .map(({ source_branch, ...item }) => {
      const branch = conversationPageRequest.shape.branch.safeParse(source_branch)
      return branch.success ? { ...item, branch: branch.data } : item
    })
  const context = db
    .prepare(
      `SELECT count(*) prepared, count(sent_at) sent, count(acknowledged_at) acknowledged,
    sum(CASE WHEN json_extract(metadata, '$.counter')='utf8-byte-upper-bound'
      THEN json_extract(metadata, '$.estimated_tokens') END) estimated_tokens
    FROM context_log WHERE stream=?`,
    )
    .get(stream)!
  return {
    totals,
    sources: breakdown.all('$.source', '$.source', stream),
    models: breakdown.all('$.model', '$.model', stream),
    activity,
    context,
    usage: { provider_tokens: null, cost: null, storage_history: storage },
  }
}
