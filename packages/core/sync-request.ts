import { z } from 'zod'
import { pullResult, streamSchema } from '../sync/protocol.js'

const count = z.int().nonnegative()
export const requestId = z.uuid()
export const syncAck = z.strictObject({
  id: requestId,
  stream: streamSchema,
  epoch: pullResult.shape.epoch,
  cursor: pullResult.shape.cursor,
  rejected: count,
  conflicts: count,
})
export const syncStatus = z.strictObject({
  id: requestId,
  state: z.enum(['pending', 'expired', 'revoked', 'acknowledged']),
  requested_at: z.iso.datetime(),
  expires_at: z.iso.datetime(),
  acknowledged_at: z.iso.datetime().nullable(),
  stream: streamSchema.nullable(),
  rejected: count.nullable(),
  conflicts: count.nullable(),
})
export type DeviceSyncStatus = z.output<typeof syncStatus>
