import {
  ApiError,
  metadata,
  type Analytics,
  type ExportSelection,
  type GraphCitation,
  type GraphLink,
  type GraphNode,
  type Memory,
  type Message,
  type Requester,
  type Version,
} from './api'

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
      branch: 'main',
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
      branch: 'main',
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
      branch: 'main',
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
const demoVersions: Version[] = [
  {
    ...records[0],
    revision: 1,
    author: 'owner',
    created_at: '2026-12-24T11:24:00Z',
    payload: {
      kind: 'decision',
      status: 'observed',
      body: 'Export workspace history as one JSON document for easy inspection.',
      evidence: [{ message_id: 'demo-original' }],
    },
  },
  ...records.map((record) => ({ ...record, author: 'owner', created_at: '2026-12-26T10:00:00Z' })),
  {
    ...records[0],
    revision: 3,
    author: 'demo-device',
    created_at: '2026-12-26T12:00:00Z',
    conflict_id: 'demo-conflict',
    payload: {
      ...records[0].payload,
      body: 'Export workspace history as CSV for inspection in a spreadsheet.',
    },
  },
]

function demoAnalytics(items: Message[], sourceBranches: boolean): Analytics {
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
    const { occurred_at, branch } = metadata(item)
    const day = occurred_at?.slice(0, 10)
    if (!day) continue
    const group = days.get(day)
    if (group) group.messages++
    else
      days.set(day, {
        day,
        messages: 1,
        message_id: item.id,
        conversation_id: item.conversation_id,
        ...(sourceBranches && branch && { branch }),
      })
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

function demoGraph(path: string, body: unknown, records: Memory[], messages: Message[]) {
  const input = body as Partial<GraphCitation> & { query?: string; kind?: string; relation?: string }
  const nodes: GraphNode[] = records.map(({ entity_id, revision, payload: { body, kind, status } }) => ({
    entity_id,
    revision,
    body,
    kind,
    status,
  }))
  const links: GraphLink[] = records.flatMap(({ entity_id, payload }) =>
    (payload.edges ?? []).flatMap(({ relation, target, evidence }) => {
      const source = messages.find(({ id }) => id === evidence)
      return source && nodes.some((node) => node.entity_id === target)
        ? [
            {
              from: entity_id,
              target,
              relation,
              source: { message_id: source.id, conversation_id: source.conversation_id },
            },
          ]
        : []
    }),
  )
  const filtered = input.relation ? links.filter((link) => link.relation === input.relation) : links
  if (path === '/v1/graph') {
    const needle = input.query?.toLowerCase() ?? ''
    const matches = nodes.filter(
      ({ entity_id, body, kind }) =>
        (!input.kind || kind === input.kind) &&
        (body.toLowerCase().includes(needle) || entity_id.includes(needle)) &&
        (!input.relation || filtered.some((link) => link.from === entity_id || link.target === entity_id)),
    )
    const ids = new Set(matches.map(({ entity_id }) => entity_id))
    return {
      nodes: matches,
      links: filtered.filter((link) => ids.has(link.from) && ids.has(link.target)),
      more_links: false,
      cursor: null,
    }
  }
  const node = nodes.find(({ entity_id }) => entity_id === input.entity_id)
  const record = records.find(({ entity_id }) => entity_id === input.entity_id)
  if (!node || !record) throw new ApiError(404, 'graph_node_unavailable')
  if (path === '/v1/graph/neighborhood') {
    const incident = filtered.filter((link) => link.from === node.entity_id || link.target === node.entity_id)
    const ids = new Set(incident.map((link) => (link.from === node.entity_id ? link.target : link.from)))
    const sources = record.payload.evidence
      .map(({ message_id }) => messages.find(({ id }) => id === message_id))
      .filter((message) => message !== undefined)
      .map(({ id, conversation_id }) => ({ message_id: id, conversation_id }))
    return {
      node: { ...node, sources },
      neighbors: nodes.filter(({ entity_id }) => ids.has(entity_id)),
      links: incident,
      cursor: null,
    }
  }
  const proof = messages.find(
    ({ id, conversation_id }) => id === input.message_id && conversation_id === input.conversation_id,
  )
  const cited = input.edge
    ? links.some(
        (link) =>
          link.from === node.entity_id &&
          link.target === input.edge?.target &&
          link.relation === input.edge.relation &&
          link.source.message_id === input.message_id,
      )
    : record.payload.evidence.some(({ message_id }) => message_id === input.message_id)
  if (!proof || !cited || node.revision !== input.revision)
    throw new ApiError(404, 'graph_source_unavailable')
  return proof
}

export const demo: Requester = async <T,>(input: string, method = 'GET', body?: unknown): Promise<T> => {
  const url = new URL(input, location.origin)
  const path = url.pathname
  const branch = url.searchParams.get('branch')
  const scope = body as { stream?: string; query?: string; budget?: number } | undefined
  const stream = scope?.stream ?? url.searchParams.get('stream')
  const scopedMessages =
    stream === 'project:atlas'
      ? messages.slice(0, 2)
      : stream === 'project:signal'
        ? messages.slice(2)
        : messages
  const history =
    branch === null
      ? scopedMessages
      : scopedMessages.filter((message) => {
          const reported = metadata(message).branch
          return !reported || reported === branch
        })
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
    text: '<memrova-context>\n{"details":"demo-decision","quote":"Export workspace history as JSONL.","sources":["demo-original"]}\n</memrova-context>',
  }
  let result: unknown
  if (
    method !== 'GET' &&
    ![
      '/v1/search',
      '/v1/context',
      '/v1/context/export',
      '/v1/messages/resolve',
      '/v1/graph',
      '/v1/graph/neighborhood',
      '/v1/graph/evidence',
    ].includes(path)
  )
    throw new ApiError(403, 'demo_readonly')
  if (path === '/v1/projects') result = ['atlas', 'signal']
  else if (path === '/v1/backups' && method === 'GET')
    return { state: 'disabled', kind: null, latest: null, started_at: null, finished_at: null } as T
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
  else if (path === '/v1/analytics')
    result = demoAnalytics(scopedMessages, url.searchParams.get('source_branches') === '1')
  else if (path === '/v1/graph' || path.startsWith('/v1/graph/'))
    result = demoGraph(path, body, scopedRecords, scopedMessages)
  else if (path === '/v1/messages/resolve') {
    const { message_ids } = body as { message_ids: string[] }
    result = {
      items: scopedMessages
        .filter((message) => message_ids.includes(message.id))
        .map(({ id, conversation_id }) => ({ message_id: id, conversation_id })),
    }
  } else if (path === '/v1/handoffs')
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
      items: [...new Set(history.map((message) => message.conversation_id))].map((id) => ({
        conversation_id: id,
        messages: history.filter((message) => message.conversation_id === id).length,
      })),
      cursor: null,
    }
  else if (path.endsWith('/messages'))
    result = {
      items: history.filter((message) => message.conversation_id === path.split('/')[3]),
      cursor: null,
    }
  else if (path.endsWith('/versions'))
    result = {
      items: demoVersions.filter(
        (version) =>
          version.entity_id === path.split('/')[3] &&
          scopedRecords.some((record) => record.entity_id === version.entity_id),
      ),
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
  } else if (path === '/v1/context/export') {
    const { action, budget, format, branch, memory, messages } = body as ExportSelection & { action: string }
    if (action !== 'preview') throw new ApiError(403, 'demo_readonly')
    const selected = memory.map(({ entity_id, revision }) => {
      const item = scopedRecords.find(
        (record) => record.entity_id === entity_id && record.revision === revision,
      )
      if (!item) throw new ApiError(409, 'export_unavailable')
      return { entity_id, revision, quote: item.payload.body, sources: item.payload.evidence }
    })
    const cited = messages.map(({ message_id, conversation_id }) => {
      const item = scopedMessages.find(
        (row) => row.id === message_id && row.conversation_id === conversation_id,
      )
      if (!item) throw new ApiError(409, 'export_unavailable')
      return { message_id, conversation_id, quote: item.redacted_text }
    })
    const packetText = [
      '<memrova-context kind="manual">',
      ...[...selected, ...cited].map((item) => JSON.stringify(item)),
      '</memrova-context>',
    ].join('\n')
    const text =
      format === 'json'
        ? JSON.stringify({ type: '<memrova-context>', stream, branch, memory: selected, messages: cited })
        : format === 'markdown'
          ? `# Memrova context\n\n~~~text\n${packetText}\n~~~\n`
          : packetText
    const estimated_tokens = new TextEncoder().encode(text).length
    result = {
      budget,
      estimated_tokens,
      item_count: selected.length + cited.length,
      counter: 'utf8-byte-upper-bound',
      preview_id: 'demo',
      sources: [...selected.flatMap((item) => item.sources), ...cited],
      ...(estimated_tokens <= budget && { text }),
    }
  } else if (path.startsWith('/v1/context')) result = packet
  else throw new ApiError(404, 'unknown_route')
  return result as T
}
