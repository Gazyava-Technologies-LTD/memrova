import { syncAck, syncStatus } from './sync-request.js'
import { appearanceResult, appearanceUpdate } from './appearance.js'
import { z } from 'zod'
import { claimSchema, grantSchema, protocol, version } from './protocol.js'
import { pullResult, pullSchema, pushResult, pushSchema, receiptSchema } from '../sync/protocol.js'
import * as http from './http.js'

const documentResult = z.object({
  openapi: z.string(),
  info: z.object({ title: z.string(), version: z.string() }),
  paths: z.record(z.string(), z.looseObject({})),
  components: z.looseObject({}),
})

const securitySchemes = {
  bearer: { type: 'http', scheme: 'bearer' },
  browserSession: { type: 'apiKey', in: 'cookie', name: '__Host-memrova' },
  csrf: { type: 'apiKey', in: 'header', name: 'x-memrova-csrf' },
}
const protocolHeader = {
  name: 'x-memrova-protocol',
  in: 'header',
  required: true,
  schema: { type: 'string', const: protocol },
}
const revisionHeader = {
  name: 'If-Match',
  in: 'header',
  required: true,
  schema: { type: 'string', pattern: '^"[1-9][0-9]*"$' },
}

type Method = 'get' | 'post' | 'patch'
type Route = {
  path: string
  method: Method
  operationId: string
  auth?: 'public' | 'owner' | 'device'
  body?: z.ZodType
  query?: z.ZodType
  params?: z.ZodType
  response: z.ZodType
  description?: string
  web?: boolean
  cookie?: boolean
  events?: boolean
  ifMatch?: boolean
  errors?: number[]
}
const routes: Route[] = [
  {
    path: '/v1/appearance',
    method: 'get',
    operationId: 'getAppearance',
    auth: 'owner',
    response: appearanceResult,
  },
  {
    path: '/v1/appearance',
    method: 'post',
    operationId: 'saveAppearance',
    auth: 'owner',
    body: appearanceUpdate,
    response: appearanceResult,
    errors: [409, 413],
  },
  {
    path: '/v1/backups',
    method: 'get',
    operationId: 'getBackupStatus',
    auth: 'owner',
    response: http.backupStatus,
  },
  {
    path: '/v1/backups',
    method: 'post',
    operationId: 'startBackup',
    auth: 'owner',
    response: http.backupStatus,
    errors: [409, 429, 503],
  },
  { path: '/health', method: 'get', operationId: 'health', auth: 'public', response: http.okResult },
  {
    path: '/v1/login',
    method: 'post',
    operationId: 'login',
    auth: 'public',
    body: http.loginRequest,
    response: http.loginResult,
    errors: [401, 429],
  },
  {
    path: '/v1/web/mode',
    method: 'get',
    operationId: 'webMode',
    auth: 'public',
    web: true,
    response: z.strictObject({ mode: z.enum(['password', 'link', 'mini']) }),
  },
  {
    path: '/v1/web/login',
    method: 'post',
    operationId: 'webLogin',
    auth: 'public',
    web: true,
    cookie: true,
    body: z.union([http.loginRequest, http.webTicketRequest, http.webMiniAppRequest]),
    response: http.webLoginResult,
    errors: [401, 429],
  },
  {
    path: '/v1/web/login-link',
    method: 'post',
    operationId: 'createLoginLink',
    auth: 'owner',
    web: true,
    body: http.loginRequest,
    response: http.linkResult,
    errors: [429],
  },
  {
    path: '/v1/web/logout',
    method: 'post',
    operationId: 'webLogout',
    auth: 'owner',
    web: true,
    cookie: true,
    response: http.okResult,
  },
  { path: '/v1/capabilities', method: 'get', operationId: 'capabilities', response: http.capabilitiesResult },
  { path: '/v1/openapi.json', method: 'get', operationId: 'getOpenApi', response: documentResult },
  {
    path: '/v1/pairings',
    method: 'post',
    operationId: 'issuePairing',
    auth: 'owner',
    response: http.pairingResult,
  },
  {
    path: '/v1/pairings/claim',
    method: 'post',
    operationId: 'claim',
    auth: 'public',
    body: claimSchema,
    response: grantSchema,
    errors: [401, 429],
  },
  {
    path: '/v1/devices',
    method: 'get',
    operationId: 'listDevices',
    auth: 'owner',
    response: http.devicesResult,
  },
  {
    path: '/v1/devices/{id}/sync',
    method: 'get',
    operationId: 'getSyncRequest',
    auth: 'owner',
    params: http.deviceIdParams,
    response: syncStatus.nullable(),
    errors: [404],
  },
  {
    path: '/v1/devices/{id}/sync',
    method: 'post',
    operationId: 'requestSync',
    auth: 'owner',
    params: http.deviceIdParams,
    response: syncStatus,
    errors: [404, 409],
    description:
      'Queue an immediate reconciliation of the active bound project. An outstanding request is reused for up to five minutes.',
  },
  {
    path: '/v1/sync/ack',
    method: 'post',
    operationId: 'ackSync',
    auth: 'device',
    body: syncAck,
    response: http.okResult,
    errors: [404, 409],
    description:
      'Acknowledge the final committed page and report remaining rejected operations and conflicts.',
  },
  {
    path: '/v1/devices/{id}/revoke',
    method: 'post',
    operationId: 'revokeDevice',
    auth: 'owner',
    params: http.deviceIdParams,
    response: http.revokedDeviceResult,
    errors: [404],
  },
  { path: '/v1/projects', method: 'get', operationId: 'listProjects', response: http.projectsResult },
  {
    path: '/v1/projects',
    method: 'post',
    operationId: 'createProject',
    auth: 'owner',
    body: http.projectRequest,
    response: http.projectRequest,
  },
  {
    path: '/v1/bindings',
    method: 'post',
    operationId: 'bindProject',
    body: http.bindingRequest,
    response: http.bindingResult,
    errors: [404, 409],
  },
  {
    path: '/v1/jobs',
    method: 'post',
    operationId: 'createJob',
    auth: 'owner',
    body: http.jobRequest,
    response: http.jobResult,
    errors: [404],
  },
  {
    path: '/v1/jobs/{id}',
    method: 'get',
    operationId: 'getJob',
    auth: 'owner',
    params: http.entityIdParams,
    response: http.jobResult,
    errors: [404],
  },
  {
    path: '/v1/analytics',
    method: 'get',
    operationId: 'getAnalytics',
    auth: 'owner',
    query: http.analyticsRequest,
    response: http.analyticsResult,
    errors: [404],
  },
  {
    path: '/v1/events',
    method: 'get',
    operationId: 'events',
    auth: 'device',
    response: z.string(),
    events: true,
    description:
      'SSE change events carry JSON with a stream field. Comments are connection and heartbeat frames. Use sync pull to read changes.',
  },
  {
    path: '/v1/sync/push',
    method: 'post',
    operationId: 'push',
    body: pushSchema,
    response: pushResult,
    errors: [404, 503],
    description:
      'An HTTP 200 contains an individual receipt for each operation. Use the same operation ID when retrying.',
  },
  {
    path: '/v1/sync/pull',
    method: 'get',
    operationId: 'pull',
    query: pullSchema,
    response: pullResult,
    errors: [404],
    description:
      'Supply epoch and cursor together when continuing. The response includes the barrier required for push.',
  },
  {
    path: '/v1/search',
    method: 'post',
    operationId: 'search',
    body: http.searchRequest,
    response: http.searchResult,
    errors: [404],
  },
  {
    path: '/v1/graph',
    method: 'post',
    operationId: 'listGraphNodes',
    auth: 'owner',
    body: http.graphRequest,
    response: http.graphResult,
    errors: [404],
    description:
      'Page through up to 20 current, sourced records in a workspace and branch. Search by body or ID. A relationship filter selects nodes with an available incident link. Links in the overview connect nodes on the same page.',
  },
  {
    path: '/v1/graph/neighborhood',
    method: 'post',
    operationId: 'listGraphNeighbors',
    auth: 'owner',
    body: http.graphNeighborhoodRequest,
    response: http.graphNeighborhoodResult,
    errors: [404],
    description:
      'Page through up to 12 incoming or outgoing relationships with available evidence. The selected node can be outside the current overview page.',
  },
  {
    path: '/v1/graph/evidence',
    method: 'post',
    operationId: 'readGraphEvidence',
    auth: 'owner',
    body: http.graphEvidenceRequest,
    response: http.graphEvidenceResult,
    errors: [404],
    description:
      'Read one cited original message after revalidating the citing revision, its scope and, for a relationship, the target.',
  },
  {
    path: '/v1/context',
    method: 'post',
    operationId: 'getContext',
    body: http.contextRequest,
    response: http.contextResult,
    errors: [404],
  },
  {
    path: '/v1/context/export',
    method: 'post',
    operationId: 'exportContext',
    auth: 'owner',
    body: http.manualContextRequest,
    response: http.manualContextResult,
    errors: [404, 429],
    description:
      'Select 1 to 20 unique items in total. Preview can omit text when over budget. For export, pass the matching preview_id and confirm with the owner password.',
  },
  {
    path: '/v1/context/{id}',
    method: 'get',
    operationId: 'getContextStatus',
    params: http.deviceIdParams,
    query: http.streamRequest,
    response: http.contextStatusResult,
    errors: [404],
  },
  {
    path: '/v1/handoffs',
    method: 'get',
    operationId: 'listHandoffs',
    query: http.handoffsRequest,
    response: http.handoffsResult,
    errors: [404],
  },
  {
    path: '/v1/handoffs',
    method: 'post',
    operationId: 'saveHandoff',
    body: http.saveHandoffRequest,
    response: receiptSchema,
    errors: [404, 503],
  },
  {
    path: '/v1/memories',
    method: 'post',
    operationId: 'remember',
    body: http.rememberRequest,
    response: receiptSchema,
    errors: [404, 503],
  },
  {
    path: '/v1/memories/{id}',
    method: 'patch',
    operationId: 'update',
    body: http.updateRequest,
    params: http.entityIdParams,
    ifMatch: true,
    response: receiptSchema,
    errors: [404, 412, 503],
    description: 'The path ID must match entity_id. If-Match is the quoted base_rev from the body.',
  },
  {
    path: '/v1/memories/{id}/versions',
    method: 'get',
    operationId: 'listMemoryVersions',
    params: http.entityIdParams,
    query: http.pageRequest,
    response: http.versionsResult,
    errors: [404],
  },
  {
    path: '/v1/conflicts/{id}/resolve',
    method: 'post',
    operationId: 'resolveConflict',
    auth: 'owner',
    body: http.resolutionRequest,
    params: http.entityIdParams,
    response: receiptSchema,
    errors: [404, 503],
  },
  {
    path: '/v1/deletions/preview',
    method: 'post',
    operationId: 'previewDeletion',
    body: http.deletionRequest,
    response: http.deletionPreviewResult,
    errors: [404],
  },
  {
    path: '/v1/deletions/confirm',
    method: 'post',
    operationId: 'confirmDeletion',
    auth: 'owner',
    body: http.confirmDeletionRequest,
    response: http.deletionResult,
    errors: [404, 429, 503],
  },
  {
    path: '/v1/conversations',
    method: 'get',
    operationId: 'listConversations',
    query: http.conversationPageRequest,
    response: http.conversationsResult,
    errors: [404],
  },
  {
    path: '/v1/conversations/{id}/messages',
    method: 'get',
    operationId: 'listMessages',
    params: http.entityIdParams,
    query: http.conversationPageRequest,
    response: http.messagesResult,
    errors: [404],
  },
  {
    path: '/v1/messages/resolve',
    method: 'post',
    operationId: 'resolveMessages',
    auth: 'owner',
    body: http.resolveMessagesRequest,
    response: http.resolveMessagesResult,
    errors: [404],
  },
]

function schema(zod: z.ZodType, io: 'input' | 'output') {
  const { $schema, ...body } = z.toJSONSchema(zod, { io })
  return body
}
function parameters(zod: z.ZodType, location: 'query' | 'path') {
  const { properties, required } = schema(zod, 'input')
  return Object.entries(properties ?? {}).map(([name, value]) => ({
    name,
    in: location,
    required: location === 'path' || !!required?.includes(name),
    schema: value,
  }))
}

const errorDescriptions: Record<number, string> = {
  400: 'Invalid request',
  401: 'Authentication failed',
  403: 'Required role missing',
  404: 'Resource unavailable',
  409: 'Protocol or state conflict',
  412: 'Revision precondition failed',
  413: 'Request body too large',
  429: 'Rate limited',
  503: 'Service temporarily unavailable',
}
function describe(route: Route) {
  const headers = [
    ...(route.path === '/health' ? [] : [protocolHeader]),
    ...(route.ifMatch ? [revisionHeader] : []),
    ...(route.operationId === 'pull'
      ? [
          {
            name: 'x-memrova-sync-requests',
            in: 'header',
            required: false,
            schema: { type: 'string', const: '1' },
            description: 'Opt into device sync requests on the final page for an active bound project.',
          },
        ]
      : []),
  ]
  const statuses = new Set(route.errors)
  if (route.body || route.query || route.params) statuses.add(400)
  if (route.body) statuses.add(413)
  if (route.auth !== 'public') statuses.add(401)
  if (route.auth === 'owner' || route.auth === 'device') statuses.add(403)
  if (route.path !== '/health') statuses.add(409)
  const errorContent = { 'application/json': { schema: schema(http.errorResult, 'output') } }
  return {
    operationId: route.operationId,
    description: route.description,
    'x-memrova-owner-only': route.auth === 'owner' || undefined,
    'x-memrova-device-only': route.auth === 'device' || undefined,
    'x-memrova-web-only': route.web,
    security:
      route.auth === 'public'
        ? []
        : route.auth === 'device'
          ? [{ bearer: [] }]
          : [{ bearer: [] }, { browserSession: [], csrf: [] }],
    parameters: [
      ...headers,
      ...(route.query ? parameters(route.query, 'query') : []),
      ...(route.params ? parameters(route.params, 'path') : []),
    ],
    requestBody: route.body
      ? { required: true, content: { 'application/json': { schema: schema(route.body, 'input') } } }
      : undefined,
    responses: {
      '200': {
        description: 'Success',
        content: {
          [route.events ? 'text/event-stream' : 'application/json']: {
            schema: schema(route.response, 'output'),
          },
        },
        headers: route.cookie
          ? { 'Set-Cookie': { schema: { type: 'string' } } }
          : route.operationId === 'pull'
            ? {
                'x-memrova-sync-request': {
                  schema: { type: 'string', format: 'uuid' },
                  description: 'Pending request ID for this device, when offered.',
                },
              }
            : undefined,
      },
      ...Object.fromEntries(
        [...statuses].map((status) => [
          status,
          {
            description: errorDescriptions[status],
            content: errorContent,
            headers:
              status === 429
                ? {
                    'Retry-After': {
                      schema: { type: 'integer', minimum: 0 },
                      description: 'Delay in seconds',
                    },
                  }
                : undefined,
          },
        ]),
      ),
      default: { description: 'API error', content: errorContent },
    },
  }
}

export function openapi() {
  const paths: Record<string, Partial<Record<Method, ReturnType<typeof describe>>>> = {}
  for (const route of routes) (paths[route.path] ??= {})[route.method] = describe(route)
  return {
    openapi: '3.1.0',
    info: { title: 'Memrova client API', version },
    paths,
    components: { securitySchemes },
  }
}
