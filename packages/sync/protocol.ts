import { z } from 'zod'
import { redact } from '../adapters/privacy.js'
import { historySchema } from '../adapters/schema.js'
import { handoffSchema, memorySchema } from '../memory/schema.js'

export class SyncError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
  ) {
    super(code)
  }
}

export function checked<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input)
  if (!result.success) throw new SyncError(400, 'invalid_sync_data')
  return result.data
}

export const streamSchema = z
  .string()
  .regex(/^(global|project:[A-Za-z0-9._-]{1,128})$/)
  .refine((value) => redact(value) === value)
export const idSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/)
  .refine((value) => redact(value) === value)
const token = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/)
const number = z.int().positive()
const base = { op_id: idSchema, entity_id: idSchema, base_rev: number.nullable() }

export const operationSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ ...base, type: z.literal('message.put'), payload: historySchema }),
    z.strictObject({ ...base, type: z.literal('memory.create'), base_rev: z.null(), payload: memorySchema }),
    z.strictObject({ ...base, type: z.literal('memory.update'), base_rev: number, payload: memorySchema }),
    z.strictObject({ ...base, type: z.literal('handoff.save'), payload: handoffSchema }),
  ])
  .refine((op) => op.type !== 'message.put' || op.entity_id === op.payload.id)
export type Operation = z.infer<typeof operationSchema>

export const pushSchema = z.strictObject({
  stream: streamSchema,
  epoch: token,
  barrier: token,
  operations: z.array(operationSchema).min(1).max(64),
})
export type Push = z.infer<typeof pushSchema>

export const pullSchema = z
  .strictObject({
    stream: streamSchema,
    epoch: token.optional(),
    cursor: token.optional(),
  })
  .refine((value) => !!value.epoch === !!value.cursor)
export type Pull = z.infer<typeof pullSchema>

export const receiptSchema = z
  .strictObject({
    op_id: idSchema,
    canonical_id: idSchema.optional(),
    outcome: z.enum(['applied', 'duplicate', 'conflict', 'rejected', 'retry']),
    revision: number.optional(),
    server_seq: number.optional(),
    conflict_id: idSchema.optional(),
    code: idSchema.optional(),
  })
  .refine((value) => {
    if (value.outcome === 'conflict') return !!value.conflict_id && !!value.revision && !!value.server_seq
    if (value.outcome === 'applied' || value.outcome === 'duplicate')
      return !!value.revision && !!value.server_seq
    return true
  })
export type Receipt = z.infer<typeof receiptSchema>

export const pushResult = z.strictObject({
  stream: streamSchema,
  epoch: token,
  results: z.array(receiptSchema).min(1).max(64),
})

const revision = {
  server_seq: number,
  entity_id: idSchema,
  revision: number,
  base_rev: number.nullable(),
  parent_rev: number.nullable(),
  author: idSchema,
  created_at: z.iso.datetime(),
  conflict_id: idSchema.nullable(),
  resolved_id: idSchema.nullable(),
}
export const eventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...revision, kind: z.literal('message'), payload: historySchema }),
  z.strictObject({ ...revision, kind: z.literal('memory'), payload: memorySchema }),
  z.strictObject({ ...revision, kind: z.literal('handoff'), payload: handoffSchema }),
  z.strictObject({
    kind: z.literal('deleted'),
    entity_id: idSchema,
    server_seq: number,
    deleted_at: z.iso.datetime(),
  }),
])
export type Event = z.infer<typeof eventSchema>
export type Revision = Exclude<Event, { kind: 'deleted' }>

export const pullResult = z.strictObject({
  stream: streamSchema,
  epoch: token,
  cursor: token,
  barrier: token,
  events: z.array(eventSchema).max(64),
  more: z.boolean(),
})
