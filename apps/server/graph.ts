import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  graphEvidenceRequest,
  graphNeighborhoodRequest,
  graphRequest,
  type graphEvidenceResult,
  type graphNeighborhoodResult,
  type graphResult,
} from '../../packages/core/http.js'
import type { Memory } from '../../packages/memory/schema.js'
import { memoryVisibility } from '../../packages/search/index.js'
import { idSchema, SyncError } from '../../packages/sync/protocol.js'

type Graph = z.infer<typeof graphResult>
type Neighborhood = z.infer<typeof graphNeighborhoodResult>
type Evidence = z.infer<typeof graphEvidenceResult>
type Relation = Graph['links'][number]['relation']
type Source = Graph['links'][number]['source']
type Body = z.infer<typeof graphRequest>
type Row = Record<string, SQLOutputValue>
const pageSize = 20
const linkLimit = 80
const neighborPageSize = 12
const neighborhoodPosition = z.tuple([idSchema, z.enum(['in', 'out']), z.string(), idSchema])
const utf8CaseFold = new WeakSet<DatabaseSync>()
const originals = 'sync_heads h JOIN sync_revisions msg USING(stream,entity_id,revision)'

// A citation must identify an original message that was already present when the
// citing revision was accepted. An edited, disputed or deleted original cannot prove it.
function original(row: string, id: string, conversation = 'NULL') {
  return `h.stream=${row}.stream AND h.entity_id=${id} AND h.conflicted=0 AND msg.kind='message'
      AND msg.server_seq<=${row}.server_seq
      AND (msg.payload->>'branch' IS NULL OR msg.payload->>'branch'=scope.branch)
      AND (${conversation} IS NULL OR msg.payload->>'conversation_id'=${conversation})
      AND NOT EXISTS (SELECT 1 FROM sync_tombstones t WHERE t.stream=h.stream AND t.entity_id=h.entity_id)`
}

function visible(row: string) {
  const verification = `${row}.payload->>'$.verification.evidence'`
  return `${memoryVisibility(row, {
    stream: 'scope.stream',
    branch: 'scope.branch',
    worktree: 'scope.worktree',
    device: "'owner'",
    now: 'scope.checked_at',
  })}
    AND NOT EXISTS (
      SELECT 1 FROM json_each(${row}.payload,'$.evidence') citation
      WHERE NOT EXISTS (SELECT 1 FROM ${originals}
        WHERE ${original(row, "citation.value->>'message_id'", "citation.value->>'conversation_id'")})
    )
    AND (${verification} IS NULL OR EXISTS (SELECT 1 FROM ${originals} WHERE ${original(row, verification)}))`
}

const current = `sync_revisions r JOIN memory_index i USING(stream,entity_id,revision)`
const nearby = `JOIN sync_revisions n ON n.stream=j.stream AND n.entity_id=j.entity_id AND n.revision=j.revision`
const adjacency = [
  {
    direction: 'out',
    from: `json_each(r.payload,'$.edges') e
      JOIN memory_index j ON j.stream=r.stream AND j.entity_id=e.value->>'target' ${nearby}`,
    where: `${visible('n')} AND EXISTS (SELECT 1 FROM ${originals} WHERE ${original('r', "e.value->>'evidence'")})`,
  },
  {
    direction: 'in',
    // sync_sources also stores historical references. Test the current payload
    // before treating a candidate as an incoming edge.
    from: `sync_sources f
      JOIN memory_index j ON j.stream=f.stream AND j.entity_id=f.entity_id ${nearby}
      JOIN json_each(n.payload,'$.edges') e ON e.value->>'target'=r.entity_id`,
    where: `f.stream=r.stream AND f.source_id=r.entity_id AND ${visible('n')}
      AND EXISTS (SELECT 1 FROM ${originals} WHERE ${original('n', "e.value->>'evidence'")})`,
  },
] as const
const order = 'neighbor, direction, relation, evidence'

function query(db: DatabaseSync, input: Pick<Body, 'stream' | 'branch' | 'worktree'>) {
  const checkedAt = new Date().toISOString()
  return (sql: string, ...args: SQLInputValue[]) =>
    db
      .prepare(`WITH scope(stream,branch,worktree,checked_at) AS (VALUES(?,?,?,?)) ${sql}`)
      .all(input.stream, input.branch, input.worktree ?? null, checkedAt, ...args)
}

type RunQuery = ReturnType<typeof query>

function cursorKey(db: DatabaseSync, type: string, input: Body, ...filters: unknown[]) {
  const epoch = db.prepare('SELECT epoch FROM sync_streams WHERE stream=?').get(input.stream)?.epoch
  return createHash('sha256')
    .update(JSON.stringify([type, epoch, input.stream, input.branch, input.worktree, ...filters]))
    .digest('hex')
}

function readCursor<T extends z.ZodType>(input: Body, key: string, position: T): z.infer<T> | undefined {
  if (!input.cursor) return undefined
  try {
    const [value] = z
      .tuple([position, z.literal(key)])
      .parse(JSON.parse(Buffer.from(input.cursor, 'base64url').toString()))
    return value as z.infer<T>
  } catch {
    throw new SyncError(400, 'invalid_cursor')
  }
}

function nextCursor(value: unknown, key: string) {
  return Buffer.from(JSON.stringify([value, key])).toString('base64url')
}

function trimBody(value: string) {
  return value.length <= 240 ? value : value.slice(0, 240).replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

function record(row: Row) {
  const payload = JSON.parse(String(row.payload)) as Memory
  const node = {
    entity_id: String(row.entity_id),
    revision: Number(row.revision),
    kind: payload.kind,
    status: payload.status,
    body: trimBody(payload.body),
  }
  return { node, payload, sequence: Number(row.server_seq) }
}

function readNode(run: RunQuery, entity: string) {
  const [row] = run(
    `SELECT r.* FROM scope CROSS JOIN ${current}
    WHERE r.entity_id=? AND ${visible('r')}`,
    entity,
  )
  return row ? record(row) : undefined
}

type RecordData = ReturnType<typeof record>

function proof(run: RunQuery, item: RecordData, id: string, conversation?: string, includePayload = false) {
  const [row] = run(
    `, request AS (SELECT stream, ? server_seq, ? id, ? conversation_id FROM scope)
    SELECT msg.payload->>'conversation_id' AS conversation_id ${includePayload ? ', msg.payload' : ''}
    FROM request r CROSS JOIN scope CROSS JOIN ${originals}
    WHERE ${original('r', 'r.id', 'r.conversation_id')}`,
    item.sequence,
    id,
    conversation ?? null,
  )
  return row
}

function citation(run: RunQuery, item: RecordData, id: string, conversation?: string): Source | undefined {
  const row = proof(run, item, id, conversation)
  return row ? { message_id: id, conversation_id: String(row.conversation_id) } : undefined
}

function overview(db: DatabaseSync, input: Body): Graph {
  const run = query(db, input)
  const needle = input.query?.toLowerCase() || null
  if (needle && !utf8CaseFold.has(db)) {
    db.function('memrova_graph_lower', { deterministic: true }, (value) => String(value).toLowerCase())
    utf8CaseFold.add(db)
  }
  const key = cursorKey(db, 'overview', input, needle, input.kind, input.relation)
  const before = readCursor(input, key, z.int().positive())
  const rows = run(
    `SELECT r.* FROM scope CROSS JOIN ${current}
    WHERE r.kind='memory' AND ${visible('r')}
      ${before ? 'AND r.server_seq < ?' : ''}
      ${input.kind ? "AND r.payload->>'kind'=?" : ''}
      ${needle ? "AND (instr(lower(r.entity_id),?)>0 OR instr(memrova_graph_lower(r.payload->>'body'),?)>0)" : ''}
      ${
        input.relation
          ? `AND (${adjacency
              .map(
                ({ from, where }) => `EXISTS (
          SELECT 1 FROM ${from} WHERE e.value->>'relation'=? AND ${where}
        )`,
              )
              .join(' OR ')})`
          : ''
      }
    ORDER BY r.server_seq DESC LIMIT ?`,
    ...(before ? [before] : []),
    ...(input.kind ? [input.kind] : []),
    ...(needle ? [needle, needle] : []),
    ...(input.relation ? [input.relation, input.relation] : []),
    pageSize + 1,
  )
  const items = rows.slice(0, pageSize).map(record)
  const page = new Set(items.map(({ node }) => node.entity_id))
  const links = new Map<string, Graph['links'][number]>()
  for (const item of items) {
    for (const edge of item.payload.edges ?? []) {
      if (links.size > linkLimit) break
      if (!page.has(edge.target) || (input.relation && edge.relation !== input.relation)) continue
      const from = item.node.entity_id
      const edgeKey = JSON.stringify([from, edge.target, edge.relation, edge.evidence])
      if (links.has(edgeKey)) continue
      const source = citation(run, item, edge.evidence)
      if (source) links.set(edgeKey, { from, target: edge.target, relation: edge.relation, source })
    }
  }
  return {
    nodes: items.map(({ node }) => node),
    links: [...links.values()].slice(0, linkLimit),
    more_links: links.size > linkLimit,
    cursor: rows.length > pageSize ? nextCursor(items.at(-1)!.sequence, key) : null,
  }
}

function neighborhood(db: DatabaseSync, input: z.infer<typeof graphNeighborhoodRequest>): Neighborhood {
  const run = query(db, input)
  const key = cursorKey(db, 'neighborhood', input, input.entity_id, input.relation)
  const after = readCursor(input, key, neighborhoodPosition)
  const item = readNode(run, input.entity_id)
  if (!item) throw new SyncError(404, 'graph_node_unavailable')
  const rows = run(
    `, anchor AS (
    SELECT r.* FROM scope CROSS JOIN ${current}
    WHERE r.entity_id=? AND r.stream=scope.stream
  ), incident AS (
    ${adjacency
      .map(
        ({ direction, from, where }) => `SELECT n.entity_id AS neighbor, '${direction}' AS direction,
        e.value->>'relation' AS relation, e.value->>'evidence' AS evidence
      FROM anchor r CROSS JOIN scope CROSS JOIN ${from}
      WHERE ${where} ${input.relation ? "AND e.value->>'relation'=?" : ''}`,
      )
      .join(' UNION ')}
  ) SELECT * FROM incident ${after ? `WHERE (${order}) > (?,?,?,?)` : ''}
    ORDER BY ${order} LIMIT ?`,
    input.entity_id,
    ...(input.relation ? [input.relation, input.relation] : []),
    ...(after ?? []),
    neighborPageSize + 1,
  )
  const neighbors = new Map<string, RecordData>()
  const links = rows.slice(0, neighborPageSize).map((row) => {
    const id = String(row.neighbor)
    if (!neighbors.has(id)) neighbors.set(id, readNode(run, id)!)
    const outgoing = row.direction === 'out'
    const source = citation(run, outgoing ? item : neighbors.get(id)!, String(row.evidence))!
    return {
      from: outgoing ? input.entity_id : id,
      target: outgoing ? id : input.entity_id,
      relation: row.relation as Relation,
      source,
    }
  })
  const sources = [
    ...new Map(
      item.payload.evidence.map(({ message_id, conversation_id }) => [
        message_id,
        citation(run, item, message_id, conversation_id)!,
      ]),
    ).values(),
  ]
  const last = rows[neighborPageSize - 1]
  return {
    node: { ...item.node, body: item.payload.body, sources },
    neighbors: [...neighbors.values()].map(({ node }) => node),
    links,
    cursor:
      rows.length > neighborPageSize
        ? nextCursor([last.neighbor, last.direction, last.relation, last.evidence], key)
        : null,
  }
}

function readEvidence(db: DatabaseSync, input: z.infer<typeof graphEvidenceRequest>): Evidence {
  const run = query(db, input)
  const item = readNode(run, input.entity_id)
  const fail = () => new SyncError(404, 'graph_source_unavailable')
  if (!item || item.node.revision !== input.revision) throw fail()
  const cited = input.edge
    ? item.payload.edges?.some(
        ({ target, relation, evidence }) =>
          target === input.edge?.target && relation === input.edge.relation && evidence === input.message_id,
      ) && readNode(run, input.edge.target)
    : item.payload.evidence.some(
        ({ message_id, conversation_id }) =>
          message_id === input.message_id && (!conversation_id || conversation_id === input.conversation_id),
      )
  if (!cited) throw fail()
  const row = proof(run, item, input.message_id, input.conversation_id, true)
  if (!row) throw fail()
  const { redacted_text, seq, role, source, model, occurred_at } = JSON.parse(
    String(row.payload),
  ) as Evidence['payload'] & Pick<Evidence, 'redacted_text' | 'seq'>
  return {
    stream: input.stream,
    id: input.message_id,
    conversation_id: input.conversation_id,
    seq,
    redacted_text,
    payload: { role, source, model, occurred_at },
  }
}

function readSnapshot<T>(db: DatabaseSync, read: () => T) {
  // All statements in a response observe the same accepted revisions, even if a
  // separate SQLite writer changes an original while the request is in flight.
  db.exec('BEGIN')
  try {
    return read()
  } finally {
    db.exec('ROLLBACK')
  }
}

export function graphRoutes(
  app: FastifyInstance,
  database: (stream: string) => DatabaseSync,
  owner: (req: FastifyRequest) => void,
) {
  app.post('/v1/graph', async (req) => {
    owner(req)
    const input = graphRequest.parse(req.body)
    const db = database(input.stream)
    return readSnapshot(db, () => overview(db, input))
  })
  app.post('/v1/graph/neighborhood', async (req) => {
    owner(req)
    const input = graphNeighborhoodRequest.parse(req.body)
    const db = database(input.stream)
    return readSnapshot(db, () => neighborhood(db, input))
  })
  app.post('/v1/graph/evidence', async (req) => {
    owner(req)
    const input = graphEvidenceRequest.parse(req.body)
    const db = database(input.stream)
    return readSnapshot(db, () => readEvidence(db, input))
  })
}
