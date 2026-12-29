import { z } from 'zod'
import { historySchema } from '../adapters/schema.js'
import { contextInput, handoffSchema, memorySchema } from '../memory/schema.js'
import { searchInput } from '../search/index.js'
import { eventSchema, idSchema, operationSchema, streamSchema } from '../sync/protocol.js'
import { claimSchema } from './protocol.js'

const projectId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const bearer = z.string().regex(/^[\w-]{43}$/)
const count = z.int().nonnegative()
const timestamp = z.iso.datetime()
const searchMode = z.enum(['recent', 'fts5', 'hybrid'])
const delivery = z.enum(['prepared', 'sent', 'acknowledged'])

export const loginRequest = z.strictObject({ password: z.string().min(1).max(512) })
export const loginResult = z.strictObject({ token: bearer })
export const webTicketRequest = z.strictObject({ ticket: z.string().length(43) })
export const webMiniAppRequest = z.strictObject({ initData: z.string().max(8192) })
export const capabilitiesResult = z.strictObject({
  protocol: z.string(),
  fts5: z.boolean(),
  vectorVersion: z.string().nullable(),
  features: z.array(z.string()),
})
export const pairingResult = z.strictObject({ code: claimSchema.shape.code, expires_at: timestamp })
export const projectRequest = z.strictObject({ id: projectId })
export const projectsResult = z.array(projectId)
export const deviceIdParams = z.strictObject({ id: z.uuid() })
export const entityIdParams = z.strictObject({ id: idSchema })
export const revokedDeviceResult = deviceIdParams.extend({ revoked_at: timestamp })
export const devicesResult = z.array(
  deviceIdParams.extend({
    name: z.string(),
    version: z.string(),
    last_seen: timestamp,
    revoked_at: timestamp.nullable(),
  }),
)
export const bindingRequest = z.strictObject({
  profile: idSchema,
  project_id: projectId,
  root_hash: hash,
  remote: z.string().max(512).optional(),
})
export const bindingResult = bindingRequest.pick({ project_id: true })
export const jobRequest = z.strictObject({
  id: idSchema,
  stream: streamSchema,
  branch: z.string().min(1).max(256),
})
export const jobResult = jobRequest.extend({
  state: z.enum(['pending', 'done', 'failed']),
  attempts: count,
  indexed: count,
  last_error: z.string().nullable(),
})

export const streamRequest = z.strictObject({ stream: streamSchema })
export const pageRequest = streamRequest.extend({
  limit: z.coerce.number<number>().int().min(1).max(100).default(25),
  cursor: z.string().max(512).optional(),
})
export const conversationPageRequest = pageRequest.extend({ branch: contextInput.shape.branch.optional() })
const paged = <T extends z.ZodType>(item: T) =>
  z.strictObject({ items: z.array(item), cursor: z.string().nullable() })
const messageFields = {
  stream: streamSchema,
  id: z.string(),
  conversation_id: z.string(),
  seq: z.int(),
  redacted_text: z.string(),
}
export const conversationsResult = paged(z.strictObject({ conversation_id: z.string(), messages: count }))
// Older rows can contain arbitrary JSON, while sync rows use HistoryMessage.
export const messagesResult = paged(
  z.strictObject({
    ...messageFields,
    payload: z.union([historySchema, z.unknown()]).describe('Normalized message or legacy JSON payload'),
  }),
)
const memoryRevision = eventSchema.options[1]
export const versionsResult = paged(memoryRevision.extend({ stream: streamSchema }))
export const searchRequest = searchInput.extend({ stream: streamSchema })
export const searchResult = z.strictObject({
  messages: z.array(
    z.strictObject({ ...messageFields, payload: z.string().describe('JSON-encoded message payload') }),
  ),
  memories: z.strictObject({
    mode: searchMode,
    fallback: z.string().optional(),
    hits: z.array(
      z.strictObject({
        entity_id: idSchema,
        revision: z.int().positive(),
        payload: memorySchema,
        score: z.number(),
        reasons: z.array(z.string()),
      }),
    ),
  }),
})
export const contextRequest = contextInput.extend({ stream: streamSchema })
const reason = z.strictObject({ entity_id: idSchema, revision: z.int().positive(), reason: z.string() })
const contextMetadata = z.strictObject({
  context_id: z.uuid(),
  prepared_at: timestamp,
  policy: z.int(),
  agent: idSchema.optional(),
  budget: count,
  counter: z.literal('utf8-byte-upper-bound'),
  estimated_tokens: count,
  state: z.enum(['choose', 'resume', 'no-task']),
  warnings: z.array(z.string()),
  mode: searchMode,
  included: z.array(reason),
  skipped: z.array(reason),
})
export const contextResult = contextMetadata.extend({ text: z.string(), delivery: z.literal('prepared') })
export const contextStatusResult = contextMetadata.extend({
  stream: streamSchema,
  sent_at: timestamp.nullable(),
  acknowledged_at: timestamp.nullable(),
  delivery,
})
export const handoffsRequest = streamRequest.extend({
  branch: z.string(),
  task_id: idSchema.optional(),
  worktree: z.string().optional(),
})
export const handoffsResult = z.array(
  eventSchema.options[2].pick({
    entity_id: true,
    revision: true,
    created_at: true,
    payload: true,
  }),
)

export const resolutionSchema = z.strictObject({
  op_id: idSchema,
  base_rev: z.int().positive(),
  payload: z.union([memorySchema, handoffSchema, historySchema]),
})
export const resolutionRequest = resolutionSchema.extend({ stream: streamSchema })
export const memoryUpdateParams = z.object({
  entity_id: idSchema,
  base_rev: operationSchema.options[2].shape.base_rev,
})
export const rememberRequest = operationSchema.options[1]
  .partial({ type: true })
  .extend({ stream: streamSchema })
export const updateRequest = operationSchema.options[2]
  .partial({ type: true })
  .extend({ stream: streamSchema })
export const saveHandoffRequest = operationSchema.options[3]
  .partial({ type: true })
  .extend({ stream: streamSchema })
export const deletionRequest = streamRequest.extend({ entity_id: idSchema })
export const confirmDeletionRequest = deletionRequest.extend({
  password: z.string().max(512),
  confirmation: z.string(),
})
export const deletionPreviewResult = z.strictObject({ ids: z.array(idSchema), confirmation: hash })
export const deletionResult = streamRequest.extend({
  deleted: count,
  entity_ids: z.array(idSchema),
  rebuilt: z.array(idSchema).default([]),
})

export const storageHistoryDays = 30
const storageHistoryPoint = z.strictObject({ day: z.iso.date(), bytes: count.nullable() })
export type StorageHistoryPoint = z.infer<typeof storageHistoryPoint>
export const analyticsRequest = streamRequest.extend({
  source_branches: z
    .literal('1')
    .optional()
    .describe('Include the branch of each activity source when known'),
})
export const analyticsResult = z.strictObject({
  totals: z.strictObject({
    messages: count,
    conversations: count,
    tool_calls: count,
    tool_results: count,
    undated_messages: count,
  }),
  sources: z.array(z.strictObject({ name: z.string().nullable(), messages: count })),
  models: z.array(z.strictObject({ name: z.string().nullable(), messages: count })),
  activity: z.array(
    z.strictObject({
      day: z.iso.date(),
      messages: count,
      message_id: z.string(),
      conversation_id: z.string(),
      branch: contextInput.shape.branch.optional(),
    }),
  ),
  context: z.strictObject({
    prepared: count,
    sent: count,
    acknowledged: count,
    estimated_tokens: count.nullable(),
  }),
  usage: z.strictObject({
    provider_tokens: z.null(),
    cost: z.null(),
    storage_history: z.array(storageHistoryPoint).length(storageHistoryDays).nullable(),
  }),
})
export const errorResult = z.strictObject({
  code: z.string(),
  message: z.string(),
  request_id: z.string(),
  retryable: z.boolean(),
})
export const okResult = z.strictObject({ ok: z.literal(true) })
export const linkResult = z.strictObject({ ticket: bearer })
export const webLoginResult = z.strictObject({ csrf: bearer })

export const messageScope = streamRequest.extend({ branch: contextInput.shape.branch })
export const messageSource = z.strictObject({ message_id: idSchema, conversation_id: idSchema })
const graphKind = memorySchema.shape.kind
const graphRelation = memorySchema.shape.edges.unwrap().element.shape.relation
const graphScope = messageScope.extend({ worktree: contextInput.shape.worktree })
const graphCursor = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(512)
const graphEntity = z.strictObject({ entity_id: idSchema, revision: z.int().positive() })
const graphNode = graphEntity.extend({
  kind: graphKind,
  status: memorySchema.shape.status,
  body: z.string().max(241),
})
const graphLink = z.strictObject({
  from: idSchema,
  target: idSchema,
  relation: graphRelation,
  source: messageSource,
})
export const graphRequest = graphScope.extend({
  query: z.string().trim().max(512).optional(),
  kind: graphKind.optional(),
  relation: graphRelation.optional(),
  cursor: graphCursor.optional(),
})
export const graphResult = z.strictObject({
  nodes: z.array(graphNode).max(20),
  links: z.array(graphLink).max(80),
  more_links: z.boolean(),
  cursor: graphCursor.nullable(),
})
export const graphNeighborhoodRequest = graphScope.extend({
  entity_id: idSchema,
  relation: graphRelation.optional(),
  cursor: graphCursor.optional(),
})
export const graphNeighborhoodResult = z.strictObject({
  node: graphNode.extend({
    body: memorySchema.shape.body,
    sources: z.array(messageSource).max(64),
  }),
  neighbors: z.array(graphNode).max(12),
  links: z.array(graphLink).max(12),
  cursor: graphCursor.nullable(),
})
export const graphEvidenceRequest = graphScope.extend({
  ...graphEntity.shape,
  ...messageSource.shape,
  edge: z.strictObject({ target: idSchema, relation: graphRelation }).optional(),
})
export const graphEvidenceResult = z.strictObject({
  ...messageFields,
  payload: historySchema.pick({ role: true, source: true, model: true, occurred_at: true }),
})
export const resolveMessagesRequest = messageScope.extend({ message_ids: z.array(idSchema).min(1).max(1000) })
export const resolveMessagesResult = z.strictObject({ items: z.array(messageSource) })
const contextSelection = messageScope.extend({
  memory: z.array(z.strictObject({ entity_id: idSchema, revision: z.int().positive() })).max(20),
  messages: z.array(messageSource).max(20),
  budget: z.int().min(0).max(5000),
  format: z.enum(['text', 'markdown', 'json']),
})
export const manualContextRequest = z
  .discriminatedUnion('action', [
    contextSelection.extend({ action: z.literal('preview') }),
    contextSelection.extend({
      action: z.literal('export'),
      password: loginRequest.shape.password,
      preview_id: hash,
    }),
  ])
  .refine(({ memory, messages }) => {
    const count = memory.length + messages.length
    return (
      count > 0 &&
      count <= 20 &&
      new Set(memory.map((item) => item.entity_id)).size === memory.length &&
      new Set(messages.map((item) => item.message_id)).size === messages.length
    )
  })
export const manualContextResult = z.strictObject({
  budget: count,
  estimated_tokens: count,
  counter: z.literal('utf8-byte-upper-bound'),
  preview_id: hash,
  item_count: count,
  sources: z.array(messageSource),
  text: z.string().optional(),
})

export const backupStatus = z.strictObject({
  state: z.enum(['disabled', 'idle', 'running', 'verified', 'failed']),
  kind: z.enum(['daily', 'manual']).nullable(),
  started_at: timestamp.nullable(),
  finished_at: timestamp.nullable(),
  latest: z
    .strictObject({
      archive: z.string().regex(/^[a-z0-9-]+\.mrv$/),
      captured_at: timestamp,
      databases: z.int().positive(),
      created: z.boolean(),
    })
    .nullable(),
})
