import { ApiError, metadata, type Analytics, type Memory, type Message, type Requester } from './api'

const conversation = 'demo-export'
const generated = 'demo-validation'
const messages: Message[] = [
  {
    id: 'demo-original',
    conversation_id: conversation,
    seq: 1,
    redacted_text:
      'Use JSONL for the workspace export. Each line should be recoverable independently. Проверка пустого проекта обязательна.',
    payload: {
      role: 'user',
      source: 'codex',
      model: 'gpt-5',
      occurred_at: '2026-12-24T11:24:00Z',
      title: 'Workspace export',
    },
  },
  {
    id: 'demo-implementation',
    conversation_id: conversation,
    seq: 2,
    redacted_text:
      'The exporter writes an empty file for an empty project and one JSON object per line for populated projects.\n\n```json\n{"kind":"message","id":"demo-original"}\n```',
    payload: {
      role: 'assistant',
      source: 'codex',
      model: 'gpt-5',
      occurred_at: '2026-12-24T11:27:00Z',
      parent_id: 'demo-original',
    },
  },
  {
    id: 'demo-fixtures',
    conversation_id: generated,
    seq: 1,
    redacted_text:
      'The search fixtures include English and Russian source messages. Проверка поиска на русском.',
    payload: {
      role: 'user',
      source: 'claude-code',
      model: 'Claude',
      occurred_at: '2026-12-25T10:00:00Z',
      title: 'Search fixtures',
    },
  },
]
const records: Memory[] = [
  {
    entity_id: 'demo-decision',
    revision: 2,
    score: 0.045,
    reasons: ['fts5', 'exact', 'pin'],
    payload: {
      kind: 'decision',
      status: 'user_stated',
      body: 'Export workspace history as JSONL so each record can be restored independently.',
      pinned: true,
      reason: 'Supports streaming validation and partial recovery.',
      evidence: [{ conversation_id: conversation, message_id: 'demo-original' }],
      edges: [{ relation: 'verified_by', target: 'demo-check', evidence: 'demo-implementation' }],
    },
  },
  {
    entity_id: 'demo-check',
    revision: 1,
    score: 0.016,
    reasons: ['fts5'],
    payload: {
      kind: 'instruction',
      status: 'observed',
      body: 'Validate the exporter with an empty project before releasing.',
      evidence: [{ conversation_id: conversation, message_id: 'demo-implementation' }],
    },
  },
  {
    entity_id: 'demo-fixture',
    revision: 1,
    score: 0.016,
    reasons: ['fts5'],
    payload: {
      kind: 'fact',
      status: 'observed',
      body: 'Search fixtures contain Russian and English messages. Проверка поиска на русском.',
      evidence: [{ conversation_id: generated, message_id: 'demo-fixtures' }],
    },
  },
]

function demoAnalytics(items: Message[]): Analytics {
  function breakdown(field: 'model' | 'source') {
    const groups = new Map<string | null, number>()
    for (const item of items) {
      const name = metadata(item)[field] ?? null
      groups.set(name, (groups.get(name) ?? 0) + 1)
    }
    return [...groups].map(([name, messages]) => ({ name, messages })).sort((a, b) => b.messages - a.messages)
  }
  const days = new Map<string, Analytics['activity'][number]>()
  for (const item of items) {
    const day = metadata(item).occurred_at?.slice(0, 10)
    if (!day) continue
    const group = days.get(day)
    if (group) group.messages++
    else days.set(day, { day, messages: 1, message_id: item.id, conversation_id: item.conversation_id })
  }
  return {
    totals: {
      messages: items.length,
      conversations: new Set(items.map((item) => item.conversation_id)).size,
      tool_calls: 0,
      tool_results: 0,
      undated_messages: items.filter((item) => !metadata(item).occurred_at).length,
    },
    sources: breakdown('source'),
    models: breakdown('model'),
    activity: [...days.values()].sort((a, b) => b.day.localeCompare(a.day)),
    context: { prepared: 0, sent: 0, acknowledged: 0, estimated_tokens: null },
    usage: { provider_tokens: null, cost: null, storage_history: null },
  }
}

export const demo: Requester = async <T,>(input: string, method = 'GET', body?: unknown): Promise<T> => {
  const url = new URL(input, location.origin)
  const path = url.pathname
  const scope = body as { stream?: string; query?: string; budget?: number } | undefined
  const stream = scope?.stream ?? url.searchParams.get('stream')
  const scopedMessages =
    stream === 'project:atlas'
      ? messages.slice(0, 2)
      : stream === 'project:signal'
        ? messages.slice(2)
        : messages
  const scopedRecords =
    stream === 'project:atlas'
      ? records.slice(0, 2)
      : stream === 'project:signal'
        ? records.slice(2)
        : records
  const packet = {
    context_id: 'demo-context',
    budget: scope?.budget ?? 4000,
    estimated_tokens: 80,
    counter: 'utf8-byte-upper-bound',
    delivery: 'prepared',
    state: 'resume',
    included: [{ entity_id: 'demo-decision', revision: 2, reason: 'pin' }],
    skipped: [],
    warnings: [],
    text: 'Example context packet for the JSONL export.',
  }
  let result: unknown
  if (method !== 'GET' && !['/v1/search', '/v1/context'].includes(path))
    throw new ApiError(403, 'demo_readonly')
  if (path === '/v1/projects') result = ['atlas', 'signal']
  else if (path === '/v1/devices')
    result = [
      {
        id: 'demo-device',
        name: 'Build workstation',
        version: '1',
        last_seen: '2026-12-26T14:00:00Z',
        revoked_at: null,
      },
    ]
  else if (path === '/v1/capabilities')
    result = { protocol: '1', fts5: true, vectorVersion: null, features: ['search', 'context'] }
  else if (path === '/v1/analytics') result = demoAnalytics(scopedMessages)
  else if (path === '/v1/handoffs')
    result =
      stream === 'project:signal'
        ? []
        : [
            {
              entity_id: 'demo-handoff',
              revision: 1,
              created_at: '2026-12-26T10:00:00Z',
              payload: {
                goal: 'Finish workspace export',
                next: 'Run the empty-project export check',
                branch: 'main',
                task_id: 'export',
                pending: ['Verify empty project', 'Check import of a partial file'],
                lifecycle: 'in_progress',
                sources: ['demo-original'],
              },
            },
          ]
  else if (path === '/v1/conversations')
    result = {
      items: [...new Set(scopedMessages.map((message) => message.conversation_id))].map((id) => ({
        conversation_id: id,
        messages: scopedMessages.filter((message) => message.conversation_id === id).length,
      })),
      cursor: null,
    }
  else if (path.endsWith('/messages'))
    result = {
      items: scopedMessages.filter((message) => message.conversation_id === path.split('/')[3]),
      cursor: null,
    }
  else if (path.endsWith('/versions'))
    result = {
      items: scopedRecords
        .filter((record) => record.entity_id === path.split('/')[3])
        .map((record) => ({ ...record, author: 'owner', created_at: '2026-12-26T10:00:00Z' })),
      cursor: null,
    }
  else if (path === '/v1/search') {
    const query = scope?.query?.toLowerCase() ?? ''
    result = {
      messages: query
        ? scopedMessages.filter((message) => message.redacted_text.toLowerCase().includes(query))
        : [],
      memories: {
        mode: query ? 'fts5' : 'recent',
        hits: scopedRecords.filter((record) => record.payload.body.toLowerCase().includes(query)),
      },
    }
  } else if (path.startsWith('/v1/context')) result = packet
  else throw new ApiError(404, 'unknown_route')
  return result as T
}
