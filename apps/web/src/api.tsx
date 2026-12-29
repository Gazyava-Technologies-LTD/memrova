import { useEffect, useState } from 'react'

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code)
  }
}

export type Source = { message_id: string; conversation_id?: string }
export type Payload = {
  kind: string
  status: string
  body: string
  evidence: Source[]
  branch?: string
  worktree?: string
  device?: string
  expires_at?: string
  model?: string
  reason?: string
  pinned?: boolean
  locked?: boolean
  lifecycle?: string
  edges?: { relation: string; target: string; evidence: string }[]
  verification?: { command: string; result: string; head: string; evidence: string }
}
export type Memory = {
  entity_id: string
  revision: number
  score: number
  reasons: string[]
  payload: Payload
}
export type Version = Pick<Memory, 'entity_id' | 'revision' | 'payload'> & {
  author: string
  created_at: string
  conflict_id?: string | null
  resolved_id?: string | null
}
export type Message = {
  id: string
  conversation_id: string
  seq: number
  redacted_text: string
  payload: unknown
}
export type Conversation = { conversation_id: string; messages: number }
export type Device = {
  id: string
  name: string
  version: string
  last_seen: string | null
  revoked_at: string | null
}
export type Handoff = {
  entity_id: string
  revision: number
  created_at: string
  payload: {
    goal: string
    next: string
    branch: string
    task_id: string
    pending: string[]
    sources: string[]
    lifecycle?: string
  }
}
export type Search = { messages: Message[]; memories: { mode: string; fallback?: string; hits: Memory[] } }
export type GraphNode = Pick<Memory, 'entity_id' | 'revision'> & Pick<Payload, 'kind' | 'status' | 'body'>
export type GraphLink = { from: string; target: string; relation: string; source: Required<Source> }
export type GraphPage = {
  nodes: GraphNode[]
  links: GraphLink[]
  more_links: boolean
  cursor: string | null
}
export type GraphNeighborhood = {
  node: GraphNode & { sources: Required<Source>[] }
  neighbors: GraphNode[]
  links: GraphLink[]
  cursor: string | null
}
export type GraphCitation = Required<Source> &
  Pick<GraphNode, 'entity_id' | 'revision'> & {
    edge?: Pick<GraphLink, 'target' | 'relation'>
  }
export type Page<T> = { items: T[]; cursor: string | null }
export type Capabilities = {
  protocol: string
  fts5: boolean
  vectorVersion: string | null
  features: string[]
}
export type Analytics = {
  totals: {
    messages: number
    conversations: number
    tool_calls: number
    tool_results: number
    undated_messages: number
  }
  sources: { name: string | null; messages: number }[]
  models: Analytics['sources']
  activity: (Source & { day: string; messages: number; branch?: string })[]
  context: { prepared: number; sent: number; acknowledged: number; estimated_tokens: number | null }
  usage: {
    provider_tokens: null
    cost: null
    storage_history: { day: string; bytes: number | null }[] | null
  }
}
export type Packet = {
  context_id: string
  budget: number
  estimated_tokens: number
  counter: string
  delivery: string
  state: string
  included: { entity_id: string; revision: number; reason: string }[]
  skipped: { entity_id: string; revision: number; reason: string }[]
  warnings: string[]
  text?: string
}
export type ExportFormat = 'text' | 'markdown' | 'json'
export type ExportSelection = {
  stream: string
  branch: string
  budget: number
  format: ExportFormat
  memory: { entity_id: string; revision: number }[]
  messages: Required<Source>[]
}
export type ExportPreview = {
  budget: number
  estimated_tokens: number
  counter: string
  preview_id: string
  item_count: number
  sources: Required<Source>[]
  text?: string
}
export type Requester = <T>(
  path: string,
  method?: string,
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal,
) => Promise<T>

export async function request<T>(
  token: string,
  path: string,
  method = 'GET',
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      'x-memrova-protocol': '1',
      ...(token && { 'x-memrova-csrf': token }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json().catch(() => undefined)
  if (!response.ok || data === undefined) throw new ApiError(response.status, data?.code ?? 'server_error')
  return data as T
}

export function useLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T> | undefined) {
  const [record, setRecord] = useState<{ key: string; data?: T; error?: unknown }>({ key: '' })
  useEffect(() => {
    const controller = new AbortController()
    const promise = load(controller.signal)
    promise?.then(
      (data) => {
        if (!controller.signal.aborted) setRecord({ key, data })
      },
      (error) => {
        if (!controller.signal.aborted) setRecord({ key, error })
      },
    )
    return () => controller.abort()
  }, [key])
  return record.key === key ? record : { key }
}

const messageFields = ['role', 'source', 'model', 'occurred_at', 'title', 'parent_id', 'branch'] as const
type MessageMetadata = Partial<Record<(typeof messageFields)[number], string>>

export function metadata(message: Message): MessageMetadata {
  let payload = message.payload
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload) as unknown
    } catch {
      return {}
    }
  }
  if (payload === null || typeof payload !== 'object') return {}
  const fields: MessageMetadata = {}
  for (const key of messageFields) {
    const value = (payload as Record<string, unknown>)[key]
    if (typeof value === 'string') fields[key] = value
  }
  return fields
}

export const statuses = [
  'verified',
  'user_stated',
  'observed',
  'inferred',
  'unverified',
  'outdated',
  'conflicted',
]
export const kinds = [
  'preference',
  'instruction',
  'fact',
  'environment',
  'architecture',
  'decision',
  'relationship',
  'task',
  'progress',
  'problem',
  'solution',
  'mistake',
]
