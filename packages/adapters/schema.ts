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
