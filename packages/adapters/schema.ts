import { z } from 'zod'
import { redact } from './privacy.js'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const clean = (value: string) => value === redact(value)
export const slug = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]{1,64}$/)
  .refine(clean)
const metadata = z.string().max(512).refine(clean).optional()

export const historySchema = z.strictObject({
  id: hash,
  conversation_id: hash,
  source: slug,
  profile: slug,
  native_id: hash,
  native_key: hash,
  seq: z.number().int().nonnegative(),
  role: z.enum(['user', 'assistant', 'system', 'tool', 'developer']),
  kind: z.enum(['text', 'tool_call', 'tool_result']),
  occurred_at: z.iso.datetime(),
  redacted_text: z.string().min(1).max(65536).refine(clean),
  origin_type: z.enum(['log', 'legacy', 'export']),
  branch: metadata,
  model: metadata,
  title: metadata,
  parent_id: hash.optional(),
})
export type HistoryMessage = z.infer<typeof historySchema>

export function sameHistoryIdentity(current: HistoryMessage, incoming: HistoryMessage) {
  return (
    current.id === incoming.id &&
    current.conversation_id === incoming.conversation_id &&
    current.source === incoming.source &&
    current.native_key === incoming.native_key &&
    current.native_id === incoming.native_id &&
    current.profile === incoming.profile &&
    current.role === incoming.role
  )
}

export function reconcileHistoryMessage(current: HistoryMessage, incoming: HistoryMessage): HistoryMessage {
  if (!sameHistoryIdentity(current, incoming)) return incoming
  // Historical copies do not establish that a recorded turn was revised.
  if (current.origin_type === 'log' && incoming.origin_type !== 'log') return current

  const branch = incoming.branch || current.branch
  const model = incoming.model || current.model
  const title = incoming.title || current.title
  const parent_id = incoming.parent_id ?? current.parent_id
  if (
    current.redacted_text === incoming.redacted_text &&
    current.origin_type === incoming.origin_type &&
    current.kind === incoming.kind &&
    current.branch === branch &&
    current.model === model &&
    current.title === title &&
    current.parent_id === parent_id
  )
    return current

  // Offsets and positions in transcript copies can change after rotation.
  return {
    ...incoming,
    seq: current.seq,
    occurred_at: current.occurred_at,
    branch,
    model,
    title,
    parent_id,
  }
}
