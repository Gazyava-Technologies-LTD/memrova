import { endpoint, protocol, version, grantSchema } from '../core/protocol.js'
import { SyncError, type Push, type Pull } from '../sync/protocol.js'

export class Client {
  readonly url: string
  constructor(
    url: string,
    private token?: string,
  ) {
    this.url = endpoint(url)
  }
  async request(
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
    extra: Record<string, string> = {},
  ) {
    if (!/^\/v1\//.test(path)) throw new RangeError('Invalid API path')
    const response = await fetch(this.url + path, {
      method,
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
      headers: {
        'x-memrova-protocol': protocol,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.token ? { authorization: 'Bearer ' + this.token } : {}),
        ...extra,
      },
      body: JSON.stringify(body),
    })
    const data = (await response.json()) as any
    if (!response.ok)
      throw Object.assign(new SyncError(response.status, data.code), {
        retryAfter: Number(response.headers.get('retry-after')),
      })
    return data
  }
  async login(password: string) {
    const { token } = await this.request('/v1/login', { password })
    return new Client(this.url, token)
  }
  async claim(name: string, code: string) {
    return grantSchema.parse(await this.request('/v1/pairings/claim', { code, name, version }))
  }
  capabilities() {
    return this.request('/v1/capabilities')
  }
  push(body: Push) {
    return this.request('/v1/sync/push', body)
  }
  pull(query: Pull) {
    return this.request('/v1/sync/pull?' + new URLSearchParams(query))
  }

  search(stream: string, scope: import('../search/index.js').Scope) {
    return this.request('/v1/search', { stream, ...scope })
  }
  getContext(stream: string, scope: import('zod').input<typeof import('../memory/schema.js').contextInput>) {
    return this.request('/v1/context', { stream, ...scope })
  }
  remember(stream: string, op: Extract<import('../sync/protocol.js').Operation, { type: 'memory.create' }>) {
    return this.request('/v1/memories', { stream, ...op })
  }
  update(stream: string, op: Extract<import('../sync/protocol.js').Operation, { type: 'memory.update' }>) {
    return this.request('/v1/memories/' + encodeURIComponent(op.entity_id), { stream, ...op }, 'PATCH', {
      'if-match': '"' + op.base_rev + '"',
    })
  }
  async *messages(stream: string, conversation: string, limit = 25) {
    let cursor: string | undefined
    do {
      const params = new URLSearchParams({ stream, limit: String(limit), ...(cursor ? { cursor } : {}) })
      const page = await this.request(
        '/v1/conversations/' + encodeURIComponent(conversation) + '/messages?' + params,
      )
      for (const item of page.items) yield item
      cursor = page.cursor
    } while (cursor)
  }
}
