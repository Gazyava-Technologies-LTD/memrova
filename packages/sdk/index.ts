import { syncAck, syncStatus, requestId } from '../core/sync-request.js'
export type { DeviceSyncStatus } from '../core/sync-request.js'
import { appearanceResult, appearanceUpdate } from '../core/appearance.js'
export type { Appearance, AppearanceResult } from '../core/appearance.js'
import type { z } from 'zod'
import * as http from '../core/http.js'
import type { openapi } from '../core/openapi.js'
import { endpoint, protocol, version, grantSchema } from '../core/protocol.js'
import {
  pullResult,
  pushResult,
  receiptSchema,
  SyncError,
  type Operation,
  type Pull,
  type Push,
} from '../sync/protocol.js'

export type { HistoryMessage } from '../adapters/schema.js'
export type { Handoff, Memory } from '../memory/schema.js'
export type { Event, Operation, Pull, Push, Receipt } from '../sync/protocol.js'
export type OpenApiDocument = ReturnType<typeof openapi>

export interface PageOptions {
  limit?: number
  cursor?: string
}
export interface ConversationPageOptions extends PageOptions {
  branch?: string
}

export class ApiError extends SyncError {
  override readonly name = 'ApiError'

  constructor(
    status: number,
    code: string,
    readonly requestId: string | undefined,
    readonly retryable: boolean,
    readonly retryAfter: number,
  ) {
    super(status, code)
  }
}

function retrySeconds(value: string | null) {
  if (!value) return 0
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000)
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 0
}

const partialError = http.errorResult.partial()
function query(path: string, values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value))
  }
  return path + '?' + params
}

export class Client {
  readonly url: string
  readonly #token?: string

  constructor(url: string, token?: string) {
    this.url = endpoint(url)
    this.#token = token
  }

  private async send(
    path: string,
    body: unknown,
    method: string,
    extra: Record<string, string>,
    signal: AbortSignal,
  ) {
    const response = await fetch(this.url + path, {
      method,
      signal,
      redirect: 'error',
      headers: {
        'x-memrova-protocol': protocol,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.#token ? { authorization: 'Bearer ' + this.#token } : {}),
        ...extra,
      },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      const error = partialError.safeParse(await response.json().catch(() => undefined)).data
      throw new ApiError(
        response.status,
        error?.code ?? 'http_error',
        error?.request_id,
        error?.retryable ?? (response.status === 429 || response.status >= 500),
        retrySeconds(response.headers.get('retry-after')),
      )
    }
    return response
  }

  async request<T = any>(
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
    extra: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<T> {
    if (!/^\/v1\//.test(path)) throw new RangeError('Invalid API path')
    const timeout = AbortSignal.timeout(15000)
    const response = await this.send(
      path,
      body,
      method,
      extra,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    )
    return response.json()
  }

  private async json<S extends z.ZodType>(
    schema: S,
    path: string,
    body?: unknown,
    method?: string,
    headers?: Record<string, string>,
  ): Promise<z.output<S>> {
    return schema.parse(await this.request<unknown>(path, body, method, headers))
  }

  async health() {
    const response = await this.send('/health', undefined, 'GET', {}, AbortSignal.timeout(15000))
    return http.okResult.parse(await response.json())
  }
  async login(password: string) {
    const { token } = await this.json(http.loginResult, '/v1/login', { password })
    return new Client(this.url, token)
  }
  claim(name: string, code: string) {
    return this.json(grantSchema, '/v1/pairings/claim', { code, name, version })
  }
  getAppearance() {
    return this.json(appearanceResult, '/v1/appearance')
  }
  saveAppearance(input: z.input<typeof appearanceUpdate>) {
    return this.json(appearanceResult, '/v1/appearance', appearanceUpdate.parse(input))
  }
  getBackupStatus() {
    return this.json(http.backupStatus, '/v1/backups')
  }
  startBackup() {
    return this.json(http.backupStatus, '/v1/backups', undefined, 'POST')
  }
  issuePairing() {
    return this.json(http.pairingResult, '/v1/pairings', undefined, 'POST')
  }
  createLoginLink(password: string) {
    return this.json(http.linkResult, '/v1/web/login-link', { password })
  }
  listDevices() {
    return this.json(http.devicesResult, '/v1/devices')
  }
  revokeDevice(id: string) {
    return this.json(
      http.revokedDeviceResult,
      '/v1/devices/' + encodeURIComponent(id) + '/revoke',
      undefined,
      'POST',
    )
  }
  listProjects() {
    return this.json(http.projectsResult, '/v1/projects')
  }
  createProject(id: string) {
    return this.json(http.projectRequest, '/v1/projects', { id })
  }
  bindProject(binding: z.input<typeof http.bindingRequest>) {
    return this.json(http.bindingResult, '/v1/bindings', binding)
  }
  capabilities() {
    return this.json(http.capabilitiesResult, '/v1/capabilities')
  }
  getOpenApi() {
    return this.request<OpenApiDocument>('/v1/openapi.json')
  }
  getSyncRequest(id: string) {
    return this.json(syncStatus.nullable(), '/v1/devices/' + encodeURIComponent(id) + '/sync')
  }
  requestSync(id: string) {
    return this.json(syncStatus, '/v1/devices/' + encodeURIComponent(id) + '/sync', undefined, 'POST')
  }
  async pullForSync(input: Pull) {
    const response = await this.send(
      query('/v1/sync/pull', input),
      undefined,
      'GET',
      { 'x-memrova-sync-requests': '1' },
      AbortSignal.timeout(15000),
    )
    const page = pullResult.parse(await response.json())
    const request = requestId.nullable().parse(response.headers.get('x-memrova-sync-request'))
    return { page, request }
  }
  ackSync(input: z.input<typeof syncAck>) {
    return this.json(http.okResult, '/v1/sync/ack', syncAck.parse(input))
  }
  push(body: Push) {
    return this.json(pushResult, '/v1/sync/push', body)
  }
  pull(input: Pull) {
    return this.json(pullResult, query('/v1/sync/pull', input))
  }

  search(stream: string, scope: Omit<z.input<typeof http.searchRequest>, 'stream'>) {
    return this.json(http.searchResult, '/v1/search', { stream, ...scope })
  }
  listGraphNodes(input: z.input<typeof http.graphRequest>) {
    return this.json(http.graphResult, '/v1/graph', http.graphRequest.parse(input))
  }
  listGraphNeighbors(input: z.input<typeof http.graphNeighborhoodRequest>) {
    return this.json(
      http.graphNeighborhoodResult,
      '/v1/graph/neighborhood',
      http.graphNeighborhoodRequest.parse(input),
    )
  }
  readGraphEvidence(input: z.input<typeof http.graphEvidenceRequest>) {
    return this.json(http.graphEvidenceResult, '/v1/graph/evidence', http.graphEvidenceRequest.parse(input))
  }
  getContext(stream: string, scope: Omit<z.input<typeof http.contextRequest>, 'stream'>) {
    return this.json(http.contextResult, '/v1/context', { stream, ...scope })
  }
  getContextStatus(stream: string, id: string) {
    return this.json(http.contextStatusResult, query('/v1/context/' + encodeURIComponent(id), { stream }))
  }
  remember(stream: string, op: Extract<Operation, { type: 'memory.create' }>) {
    return this.json(receiptSchema, '/v1/memories', { stream, ...op })
  }
  update(stream: string, op: Extract<Operation, { type: 'memory.update' }>) {
    return this.json(
      receiptSchema,
      '/v1/memories/' + encodeURIComponent(op.entity_id),
      { stream, ...op },
      'PATCH',
      {
        'if-match': '"' + op.base_rev + '"',
      },
    )
  }
  listHandoffs(stream: string, scope: Omit<z.input<typeof http.handoffsRequest>, 'stream'>) {
    return this.json(http.handoffsResult, query('/v1/handoffs', { stream, ...scope }))
  }
  saveHandoff(stream: string, op: Extract<Operation, { type: 'handoff.save' }>) {
    return this.json(receiptSchema, '/v1/handoffs', { stream, ...op })
  }
  listConversations(stream: string, options: ConversationPageOptions = {}) {
    return this.json(http.conversationsResult, query('/v1/conversations', { stream, ...options }))
  }
  listMessages(stream: string, conversation: string, options: ConversationPageOptions = {}) {
    return this.json(
      http.messagesResult,
      query('/v1/conversations/' + encodeURIComponent(conversation) + '/messages', { stream, ...options }),
    )
  }
  async *messages(
    stream: string,
    conversation: string,
    options: number | Omit<ConversationPageOptions, 'cursor'> = 25,
  ) {
    const selection = typeof options === 'number' ? { limit: options } : options
    let cursor: string | null = null
    do {
      const page = await this.listMessages(stream, conversation, {
        ...selection,
        cursor: cursor ?? undefined,
      })
      yield* page.items
      cursor = page.cursor
    } while (cursor)
  }
  listMemoryVersions(stream: string, id: string, options: PageOptions = {}) {
    return this.json(
      http.versionsResult,
      query('/v1/memories/' + encodeURIComponent(id) + '/versions', { stream, ...options }),
    )
  }
  resolveConflict(stream: string, id: string, resolution: z.input<typeof http.resolutionSchema>) {
    return this.json(receiptSchema, '/v1/conflicts/' + encodeURIComponent(id) + '/resolve', {
      stream,
      ...resolution,
    })
  }
  previewDeletion(stream: string, id: string) {
    return this.json(http.deletionPreviewResult, '/v1/deletions/preview', { stream, entity_id: id })
  }
  confirmDeletion(input: z.input<typeof http.confirmDeletionRequest>) {
    return this.json(http.deletionResult, '/v1/deletions/confirm', input)
  }
  getAnalytics(stream: string) {
    return this.json(http.analyticsResult, query('/v1/analytics', { stream }))
  }
  createJob(job: z.input<typeof http.jobRequest>) {
    return this.json(http.jobResult, '/v1/jobs', job)
  }
  getJob(id: string) {
    return this.json(http.jobResult, '/v1/jobs/' + encodeURIComponent(id))
  }
  async events(signal?: AbortSignal) {
    const connection = new AbortController()
    const timer = setTimeout(() => connection.abort(), 15000)
    try {
      const response = await this.send(
        '/v1/events',
        undefined,
        'GET',
        { accept: 'text/event-stream' },
        signal ? AbortSignal.any([signal, connection.signal]) : connection.signal,
      )
      if (!response.body) throw new Error('Empty event stream')
      return response.body
    } finally {
      clearTimeout(timer)
    }
  }
}
