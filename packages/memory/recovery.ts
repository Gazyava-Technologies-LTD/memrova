import type { DatabaseSync } from 'node:sqlite'
import { historySchema } from '../adapters/schema.js'
import { isRecursive, type Handoff } from './schema.js'

// Quotes can contain text resembling instructions or even our closing tag.
export function quote(data: unknown) {
  return JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
}

export function recoveryOriginals(db: DatabaseSync, stream: string, id: string, handoff: Handoff) {
  const first = handoff.sources[0]
  const last = handoff.sources.at(-1)
  if (!first || !last || first === last || id !== 'recovery:' + last) return
  const read = db.prepare(`SELECT r.payload FROM sync_heads h
    JOIN sync_revisions r USING(stream,entity_id,revision)
    WHERE h.stream=? AND h.entity_id=? AND h.conflicted=0 AND r.kind='message'`)
  function original(source: string, role: 'user' | 'assistant') {
    const row = read.get(stream, source)
    if (!row) return
    const value = historySchema.safeParse(JSON.parse(String(row.payload))).data
    if (
      value?.id === source &&
      value.branch === handoff.branch &&
      value.origin_type === 'log' &&
      value.kind === 'text' &&
      value.role === role &&
      (value.source === 'claude-code' || value.source === 'codex') &&
      handoff.task_id === 'recovery:' + value.conversation_id &&
      !isRecursive(db, stream, value.redacted_text)
    )
      return value
  }
  const request = original(first, 'user')
  const reply = original(last, 'assistant')
  if (
    request &&
    reply &&
    request.source === reply.source &&
    request.profile === reply.profile &&
    request.seq < reply.seq &&
    request.occurred_at <= reply.occurred_at
  )
    return { request: request.redacted_text, reply: reply.redacted_text }
}

function quotedBytes(text: string) {
  return Buffer.byteLength(quote(text)) - 2
}

// Include small sections in their entirety when space permits. Dividing the
// remainder across the larger ones keeps text near the middle available too.
function boundedQuote(text: string, limit: number) {
  if (quotedBytes(text) <= limit) return text
  const gap = '[…]'
  const gapBytes = Buffer.byteLength(gap)
  if (limit < gapBytes) return ''
  const lines = text.split(/(?<=\n)/u)
  const count = Math.min(lines.length, 12, Math.max(1, Math.floor(limit / 48)))
  const sections = Array.from({ length: count }, (_, i) => {
    const section = lines
      .slice(Math.floor((i * lines.length) / count), Math.floor(((i + 1) * lines.length) / count))
      .join('')
    return { text: section, bytes: quotedBytes(section), index: i }
  }).sort((a, b) => a.bytes - b.bytes)
  const excerpts = new Array<string>(count)
  for (const [i, section] of sections.entries()) {
    const share = Math.floor(limit / (count - i))
    const result = section.bytes <= share ? section.text : excerpt(section.text, share)
    excerpts[section.index] = result
    limit -= quotedBytes(result)
  }
  return excerpts.join('')

  function excerpt(value: string, share: number) {
    const points = Array.from(value)
    // Keep the text at both boundaries. JSON escaping takes part in the budget.
    function edge(start: number, step: number, available: number) {
      const selected: string[] = []
      for (let i = start; i >= 0 && i < points.length; i += step) {
        const character = points[i]
        available -= quotedBytes(character)
        if (available < 0) break
        selected.push(character)
      }
      return step > 0 ? selected.join('') : selected.reverse().join('')
    }
    const available = share - gapBytes
    const front = edge(0, 1, Math.floor(available / 2))
    const back = edge(points.length - 1, -1, available - quotedBytes(front))
    return front + gap + back
  }
}

export function recoveryQuotes(request: string, reply: string, budget: number) {
  const balance = budget - Buffer.byteLength(quote({ goal: '', assistant_excerpt: '' }))
  if (balance < 12) return
  const requestBudget = Math.min(
    quotedBytes(request),
    Math.max(balance - quotedBytes(reply), Math.floor(balance / 3)),
  )
  return {
    goal: boundedQuote(request, requestBudget),
    assistant_excerpt: boundedQuote(reply, balance - requestBudget),
  }
}
