import { useEffect, useId, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, MessageSquare, Minus, Plus } from 'lucide-react'
import {
  ApiError,
  kinds,
  useLoad,
  type GraphCitation,
  type GraphLink,
  type GraphNeighborhood,
  type GraphNode,
  type GraphPage,
  type Requester,
} from './api'
import { Empty, ErrorState, type Translate } from './main'

type Props = {
  t: Translate
  label: (value: string) => string
  call: Requester
  stream: string
  branch: string
  refresh: number
  reload: () => void
  selected?: string
  select: (id?: string) => void
  open: (citation: GraphCitation) => void
}

const short = (value: string) => (value.length > 23 ? `${value.slice(0, 12)}…${value.slice(-6)}` : value)
const atNode = (link: GraphLink, id: string) => link.from === id || link.target === id
const linkKey = (link: GraphLink) =>
  JSON.stringify([link.from, link.target, link.relation, link.source.message_id])

function relationLabels(t: Translate) {
  return {
    uses: t('Uses', 'Использует'),
    depends_on: t('Depends on', 'Зависит от'),
    decided_in: t('Decided in', 'Решение принято в'),
    fixes: t('Fixes', 'Исправляет'),
    supersedes: t('Supersedes', 'Заменяет'),
    verified_by: t('Verified by', 'Проверено через'),
  } as Record<string, string>
}

function Loading({ t }: { t: Translate }) {
  return (
    <div className="notice" role="status">
      {t('Loading…', 'Загрузка…')}
    </div>
  )
}

function useCursorPage(key: string) {
  const [history, setHistory] = useState<{ key: string; cursors: string[] }>()
  const cursors = history?.key === key ? history.cursors : []
  return {
    number: cursors.length + 1,
    cursor: cursors.at(-1),
    next: (cursor: string) => setHistory({ key, cursors: [...cursors, cursor] }),
    previous: () => setHistory({ key, cursors: cursors.slice(0, -1) }),
  }
}

function GraphPager({
  page,
  cursor,
  t,
  relationships = false,
}: {
  page: ReturnType<typeof useCursorPage>
  cursor?: string | null
  t: Translate
  relationships?: boolean
}) {
  if (page.number === 1 && !cursor) return null
  return (
    <nav
      className="toolbar"
      aria-label={
        relationships ? t('Relationship pages', 'Страницы связей') : t('Graph pages', 'Страницы графа')
      }
    >
      <button className="button" disabled={page.number === 1} onClick={page.previous}>
        <ArrowLeft size={14} />
        {relationships
          ? t('Previous relationships', 'Предыдущие связи')
          : t('Previous nodes', 'Предыдущие узлы')}
      </button>
      <span className="meta" role="status">
        {t(`Page ${page.number}`, `Страница ${page.number}`)}
      </span>
      <button className="button" disabled={!cursor} onClick={() => cursor && page.next(cursor)}>
        {relationships ? t('Next relationships', 'Следующие связи') : t('Next nodes', 'Следующие узлы')}
        <ArrowRight size={14} />
      </button>
    </nav>
  )
}

export function KnowledgeGraph(p: Props) {
  const { t } = p
  const detailsId = useId()
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [relation, setRelation] = useState('')
  const [neighborhood, setNeighborhood] = useState(false)
  const [diagram, setDiagram] = useState(true)
  const [grouped, setGrouped] = useState(true)
  const [zoom, setZoom] = useState(100)
  const [graphRetry, setGraphRetry] = useState(0)
  const [neighborRetry, setNeighborRetry] = useState(0)
  const focused = neighborhood && Boolean(p.selected)
  const scope = { stream: p.stream, branch: p.branch }
  const graphKey = JSON.stringify([scope, p.refresh, query, kind, relation])
  const neighborhoodKey = JSON.stringify([scope, p.refresh, p.selected, relation])
  const catalogPage = useCursorPage(graphKey)
  const relationshipPage = useCursorPage(neighborhoodKey)
  const labels = relationLabels(t)
  useEffect(() => {
    const timer = setTimeout(() => setQuery(draft.trim()), 250)
    return () => clearTimeout(timer)
  }, [draft])
  const graph = useLoad(JSON.stringify([graphKey, catalogPage.cursor, focused, graphRetry]), (signal) =>
    focused
      ? undefined
      : p.call<GraphPage>(
          '/v1/graph',
          'POST',
          {
            ...scope,
            query,
            kind: kind || undefined,
            relation: relation || undefined,
            cursor: catalogPage.cursor,
          },
          undefined,
          signal,
        ),
  )
  const nearby = useLoad(
    JSON.stringify([neighborhoodKey, relationshipPage.cursor, neighborRetry]),
    (signal) =>
      p.selected
        ? p.call<GraphNeighborhood>(
            '/v1/graph/neighborhood',
            'POST',
            {
              ...scope,
              entity_id: p.selected,
              relation: relation || undefined,
              cursor: relationshipPage.cursor,
            },
            undefined,
            signal,
          )
        : undefined,
  )
  const display = focused ? nearby : graph
  const nodes =
    focused && nearby.data
      ? [nearby.data.node, ...nearby.data.neighbors.filter((node) => node.entity_id !== p.selected)]
      : (graph.data?.nodes ?? [])
  const links = (focused ? nearby.data?.links : graph.data?.links) ?? []
  function retry(error: unknown, mode: 'overview' | 'neighborhood') {
    if (error instanceof ApiError && error.code === 'invalid_cursor') p.reload()
    else if (mode === 'overview') setGraphRetry((count) => count + 1)
    else setNeighborRetry((count) => count + 1)
  }
  function follow(id: string) {
    p.select(id)
    setNeighborhood(true)
    document.getElementById(detailsId)?.focus()
  }

  return (
    <div className="stack">
      <section className="card">
        <div className="card-title">
          <h2>{t('Memory relationships', 'Связи в памяти')}</h2>
          <button className="button" onClick={p.reload}>
            {t('Refresh graph', 'Обновить граф')}
          </button>
        </div>
        {!focused && (
          <p className="meta">
            {t(
              'Select a node to explore its relationships across this workspace and branch.',
              'Выберите узел, чтобы посмотреть его связи во всей выбранной области и ветке.',
            )}
          </p>
        )}
        <div className="toolbar filters">
          {!focused && (
            <>
              <label>
                {t('Find a node', 'Найти узел')}
                <input
                  aria-label={t('Find a node', 'Найти узел')}
                  value={draft}
                  maxLength={512}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </label>
              <label>
                {t('Node category', 'Категория узла')}
                <select
                  aria-label={t('Node category', 'Категория узла')}
                  value={kind}
                  onChange={(event) => setKind(event.target.value)}
                >
                  <option value="">{t('All categories', 'Все категории')}</option>
                  {kinds.map((value) => (
                    <option key={value} value={value}>
                      {p.label(value)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            {t('Relationship type', 'Тип связи')}
            <select
              aria-label={t('Relationship type', 'Тип связи')}
              value={relation}
              onChange={(event) => setRelation(event.target.value)}
            >
              <option value="">{t('All relationships', 'Все связи')}</option>
              {Object.entries(labels).map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="toolbar graph-switches">
          <button className="button" aria-pressed={diagram} onClick={() => setDiagram(true)}>
            {t('Diagram', 'Диаграмма')}
          </button>
          <button className="button" aria-pressed={!diagram} onClick={() => setDiagram(false)}>
            {t('Table', 'Таблица')}
          </button>
          <button
            className="button"
            aria-pressed={focused}
            disabled={!p.selected}
            onClick={() => setNeighborhood(!focused)}
          >
            {t('One-hop neighborhood', 'Окрестность в один переход')}
          </button>
          {p.selected && (
            <button className="button" onClick={() => document.getElementById(detailsId)?.focus()}>
              {t('Inspect node', 'К сведениям об узле')}
            </button>
          )}
          {diagram && (
            <label className="check">
              <input
                type="checkbox"
                checked={grouped}
                onChange={(event) => setGrouped(event.target.checked)}
              />
              {t('Group by category', 'Группировать по категориям')}
            </label>
          )}
        </div>
        {display.error instanceof ApiError && display.error.code === 'graph_node_unavailable' ? (
          <Empty
            title={t(
              'This node is unavailable in this workspace and branch.',
              'Узел недоступен в этой области и ветке.',
            )}
          />
        ) : display.error !== undefined ? (
          <ErrorState
            t={t}
            error={display.error}
            retry={() => retry(display.error, focused ? 'neighborhood' : 'overview')}
          />
        ) : !display.data ? (
          <Loading t={t} />
        ) : (
          <>
            <div className="graph-summary meta" role="status">
              {t(
                `Nodes on this page ${nodes.length} · Relationships ${links.length}`,
                `Узлов на странице ${nodes.length} · связей ${links.length}`,
              )}
              {!focused && graph.data?.more_links && (
                <p>
                  {t(
                    'Select a node to page through its relationships.',
                    'Выберите узел, чтобы посмотреть все его связи по страницам.',
                  )}
                </p>
              )}
            </div>
            {!nodes.length ? (
              <Empty
                title={
                  query || kind || relation
                    ? t('No nodes match the filters', 'Узлов по этим фильтрам нет')
                    : t('No records in this workspace and branch', 'В этой области и ветке нет записей')
                }
              />
            ) : diagram ? (
              <>
                <div className="toolbar">
                  <button
                    className="button"
                    aria-label={t('Zoom out', 'Уменьшить масштаб')}
                    disabled={zoom === 50}
                    onClick={() => setZoom(zoom - 25)}
                  >
                    <Minus size={16} />
                  </button>
                  <output className="meta" aria-label={t('Graph zoom', 'Масштаб графа')}>
                    {zoom}%
                  </output>
                  <button
                    className="button"
                    aria-label={t('Zoom in', 'Увеличить масштаб')}
                    disabled={zoom === 175}
                    onClick={() => setZoom(zoom + 25)}
                  >
                    <Plus size={16} />
                  </button>
                  <button className="button" disabled={zoom === 100} onClick={() => setZoom(100)}>
                    {t('Reset zoom', 'Сбросить масштаб')}
                  </button>
                </div>
                <GraphDiagram
                  p={p}
                  nodes={nodes}
                  links={links}
                  selected={p.selected}
                  zoom={zoom}
                  grouped={grouped}
                />
              </>
            ) : (
              <GraphTable p={p} nodes={nodes} links={links} selected={p.selected} />
            )}
          </>
        )}
        {!focused && <GraphPager page={catalogPage} cursor={graph.data?.cursor} t={t} />}
      </section>
      {p.selected && (!focused || nearby.error === undefined) && (
        <section
          id={detailsId}
          className="card graph-node-details"
          aria-label={t('Selected node', 'Выбранный узел')}
          tabIndex={-1}
        >
          {nearby.error instanceof ApiError && nearby.error.code === 'graph_node_unavailable' ? (
            <Empty
              title={t(
                'This node is unavailable in this workspace and branch.',
                'Узел недоступен в этой области и ветке.',
              )}
            />
          ) : nearby.error !== undefined ? (
            <ErrorState t={t} error={nearby.error} retry={() => retry(nearby.error, 'neighborhood')} />
          ) : !nearby.data ? (
            <Loading t={t} />
          ) : (
            <GraphDetails p={p} data={nearby.data} follow={follow} />
          )}
          <GraphPager page={relationshipPage} cursor={nearby.data?.cursor} t={t} relationships />
        </section>
      )}
    </div>
  )
}

const nodeWidth = 210
const nodeHeight = 76
const columnGap = 40
const rowGap = 26
const padding = 18
type Point = { x: number; y: number }

function graphLayout(nodes: GraphNode[], grouped: boolean) {
  const positions = new Map<string, Point>()
  const headings: (Point & { kind: string })[] = []
  const groups = new Map<string, GraphNode[]>()
  let height = padding
  let columns = Math.min(3, nodes.length)
  if (grouped) {
    for (const node of nodes) {
      const group = groups.get(node.kind) ?? []
      group.push(node)
      groups.set(node.kind, group)
    }
    const entries = [...groups]
    columns = Math.min(3, entries.length)
    for (let index = 0; index < entries.length; index += columns) {
      const row = entries.slice(index, index + columns)
      row.forEach(([kind, records], column) => {
        const x = padding + column * (nodeWidth + columnGap)
        headings.push({ x, y: height, kind })
        records.forEach((node, slot) =>
          positions.set(node.entity_id, { x, y: height + 27 + slot * (nodeHeight + rowGap) }),
        )
      })
      height += 27 + Math.max(...row.map(([, records]) => records.length)) * (nodeHeight + rowGap)
    }
  } else {
    nodes.forEach((node, index) =>
      positions.set(node.entity_id, {
        x: padding + (index % columns) * (nodeWidth + columnGap),
        y: padding + Math.floor(index / columns) * (nodeHeight + rowGap),
      }),
    )
    height += Math.ceil(nodes.length / columns) * (nodeHeight + rowGap)
  }
  return { positions, headings, width: 2 * padding + columns * nodeWidth + (columns - 1) * columnGap, height }
}

function pathBetween(from: Point, to: Point) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const horizontal = Math.abs(dx) / nodeWidth > Math.abs(dy) / nodeHeight
  const x = from.x + nodeWidth / 2
  const y = from.y + nodeHeight / 2
  if (horizontal) {
    const start = x + (Math.sign(dx) * nodeWidth) / 2
    const end = x + dx - Math.sign(dx) * (nodeWidth / 2 + 3)
    if (Math.abs(dx) > nodeWidth + columnGap && Math.abs(dy) < nodeHeight) {
      const startCorner = start + Math.sign(dx) * 24
      const endCorner = end - Math.sign(dx) * 24
      const gutter = Math.max(y, y + dy) + nodeHeight / 2 + 12
      return `M ${start} ${y} Q ${startCorner} ${y} ${startCorner} ${gutter} H ${endCorner} Q ${endCorner} ${y + dy} ${end} ${y + dy}`
    }
    const middle = (start + end) / 2
    return `M ${start} ${y} C ${middle} ${y}, ${middle} ${y + dy}, ${end} ${y + dy}`
  }
  const start = y + (Math.sign(dy) * nodeHeight) / 2
  const end = y + dy - Math.sign(dy) * (nodeHeight / 2 + 3)
  const middle = (start + end) / 2
  return `M ${x} ${start} C ${x} ${middle}, ${x + dx} ${middle}, ${x + dx} ${end}`
}

function GraphDiagram({
  p,
  nodes,
  links,
  selected,
  zoom,
  grouped,
}: {
  p: Props
  nodes: GraphNode[]
  links: GraphLink[]
  selected?: string
  zoom: number
  grouped: boolean
}) {
  const arrow = useId()
  const { positions, headings, width, height } = graphLayout(nodes, grouped)
  const scale = zoom / 100
  return (
    <div
      className="graph-scroll"
      role="region"
      aria-label={p.t('Relationship diagram', 'Диаграмма связей')}
      tabIndex={0}
    >
      <div className="graph-extent" style={{ width: width * scale, height: height * scale }}>
        <div className="graph-canvas" style={{ width, height, transform: `scale(${scale})` }}>
          <svg width={width} height={height} aria-hidden="true">
            <defs>
              <marker
                id={arrow}
                viewBox="0 0 7 6"
                refX="6"
                refY="3"
                markerWidth="7"
                markerHeight="6"
                orient="auto"
                markerUnits="userSpaceOnUse"
              >
                <path d="M0 0 L6 3 L0 6 Z" fill="context-stroke" />
              </marker>
            </defs>
            {links.map((link) => (
              <path
                key={linkKey(link)}
                className={selected && atNode(link, selected) ? 'graph-edge graph-edge-active' : 'graph-edge'}
                d={pathBetween(positions.get(link.from)!, positions.get(link.target)!)}
                markerEnd={`url(#${arrow})`}
              />
            ))}
          </svg>
          {headings.map(({ x, y, kind }) => (
            <span className="graph-group meta" key={kind} style={{ left: x, top: y }}>
              {p.label(kind)}
            </span>
          ))}
          {nodes.map((node) => {
            const point = positions.get(node.entity_id)!
            return (
              <button
                type="button"
                key={node.entity_id}
                className="graph-node"
                aria-pressed={node.entity_id === selected}
                aria-label={`${p.t('Select node', 'Выбрать узел')} ${node.body}`}
                style={{ left: point.x, top: point.y, width: nodeWidth, height: nodeHeight }}
                onClick={() => p.select(node.entity_id)}
              >
                <span>{node.body}</span>
                <code className="meta">{short(node.entity_id)}</code>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function GraphTable({
  p,
  nodes,
  links,
  selected,
}: {
  p: Props
  nodes: GraphNode[]
  links: GraphLink[]
  selected?: string
}) {
  return (
    <div className="table-wrap">
      <table className="graph-table" aria-label={p.t('Graph records', 'Записи графа')}>
        <thead>
          <tr>
            <th scope="col">{p.t('Record', 'Запись')}</th>
            <th scope="col">{p.t('Incoming', 'Входящие')}</th>
            <th scope="col">{p.t('Outgoing', 'Исходящие')}</th>
          </tr>
        </thead>
        <tbody>
          {nodes.map((node) => (
            <tr key={node.entity_id}>
              <td>
                <button
                  className="text-button"
                  aria-pressed={node.entity_id === selected}
                  onClick={() => p.select(node.entity_id)}
                >
                  {node.body}
                </button>
                <small>
                  {p.label(node.kind)} · {p.label(node.status)}
                </small>
              </td>
              <td>{links.filter((link) => link.target === node.entity_id).length}</td>
              <td>{links.filter((link) => link.from === node.entity_id).length}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function GraphDetails({
  p,
  data,
  follow,
}: {
  p: Props
  data: GraphNeighborhood
  follow: (id: string) => void
}) {
  const { t } = p
  const { node, neighbors, links } = data
  const nodes = new Map(neighbors.map((item) => [item.entity_id, item]))
  const labels = relationLabels(t)
  function citation(source: GraphCitation, relation = false) {
    const title = relation
      ? t('Open relationship evidence', 'Открыть доказательство связи')
      : t('Open record source', 'Открыть источник записи')
    return (
      <button className="button" aria-label={`${title} ${source.message_id}`} onClick={() => p.open(source)}>
        <MessageSquare size={14} />
        {relation ? t('Open evidence', 'Открыть доказательство') : title}{' '}
        <code>{short(source.message_id)}</code>
      </button>
    )
  }
  return (
    <>
      <div className="card-title">
        <h2>{t('Selected node', 'Выбранный узел')}</h2>
        <code>
          {node.entity_id} · r{node.revision}
        </code>
      </div>
      <p className="memory-body">{node.body}</p>
      <div className="meta">
        {p.label(node.kind)} · {p.label(node.status)}
      </div>
      <div className="evidence">
        {node.sources.map((source) => (
          <div key={source.message_id}>
            {citation({ ...source, entity_id: node.entity_id, revision: node.revision })}
          </div>
        ))}
      </div>
      {links.length ? (
        <div className="table-wrap">
          <table
            className="graph-table"
            aria-label={t('Selected node relationships', 'Связи выбранного узла')}
          >
            <thead>
              <tr>
                <th scope="col">{t('Neighbor', 'Соседний узел')}</th>
                <th scope="col">{t('Relationship', 'Связь')}</th>
                <th scope="col">{t('Evidence', 'Доказательство')}</th>
              </tr>
            </thead>
            <tbody>
              {links.map((link) => {
                const outgoing = link.from === node.entity_id
                const neighbor = nodes.get(outgoing ? link.target : link.from)!
                return (
                  <tr key={linkKey(link)}>
                    <td>
                      <button className="text-button" onClick={() => follow(neighbor.entity_id)}>
                        {neighbor.body}
                      </button>
                    </td>
                    <td>
                      <small>
                        {outgoing ? <ArrowUp size={13} /> : <ArrowDown size={13} />}{' '}
                        {outgoing ? t('Outgoing', 'Исходящая') : t('Incoming', 'Входящая')}
                      </small>
                      {labels[link.relation] ?? link.relation}
                    </td>
                    <td>
                      {citation(
                        {
                          ...link.source,
                          entity_id: link.from,
                          revision: outgoing ? node.revision : neighbor.revision,
                          edge: { target: link.target, relation: link.relation },
                        },
                        true,
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="meta graph-summary">
          {t('No available relationships on this page.', 'На этой странице нет доступных связей.')}
        </p>
      )}
    </>
  )
}
