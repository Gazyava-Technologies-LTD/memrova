import { useEffect, useId, useState } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, MessageSquare, Minus, Plus } from 'lucide-react'
import { useLoad, type Memory, type Requester, type Search, type Source } from './api'
import { Empty, ErrorState, type Translate } from './main'

type Link = NonNullable<Memory['payload']['edges']>[number] & { from: string }
type Props = {
  t: Translate
  label: (value: string) => string
  call: Requester
  stream: string
  branch: string
  refresh: number
  reload: () => void
  selected?: string
  select: (node?: Memory) => void
  open: (item: Required<Source>) => void
}

const requestStep = 20
const maxRecords = 100
const evidencePageSize = 12
const short = (value: string) => (value.length > 23 ? `${value.slice(0, 12)}…${value.slice(-6)}` : value)
const atNode = (link: Link, id: string) => link.from === id || link.target === id
const linkKey = (link: Link) => JSON.stringify([link.from, link.target, link.relation, link.evidence])

function relationLabel(relation: string, t: Translate) {
  const labels: Record<string, string> = {
    uses: t('Uses', 'Использует'),
    depends_on: t('Depends on', 'Зависит от'),
    decided_in: t('Decided in', 'Решение принято в'),
    fixes: t('Fixes', 'Исправляет'),
    supersedes: t('Supersedes', 'Заменяет'),
    verified_by: t('Verified by', 'Проверено через'),
  }
  return labels[relation] ?? relation
}

function Loading({ t }: { t: Translate }) {
  return (
    <div className="notice" role="status">
      {t('Loading…', 'Загрузка…')}
    </div>
  )
}

export function KnowledgeGraph(p: Props) {
  const { t } = p
  const detailsId = useId()
  const [limit, setLimit] = useState(requestStep)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [relation, setRelation] = useState('')
  const [neighborhood, setNeighborhood] = useState(false)
  const [diagram, setDiagram] = useState(true)
  const [grouped, setGrouped] = useState(true)
  const [zoom, setZoom] = useState(100)
  const scope = [p.stream, p.branch, p.refresh]
  const data = useLoad(JSON.stringify([...scope, limit]), (signal) =>
    p.call<Search>('/v1/search', 'POST', { stream: p.stream, branch: p.branch, limit }, undefined, signal),
  )
  const records = data.data?.memories.hits ?? []
  const loaded = new Map(records.map((record) => [record.entity_id, record]))
  const selectedIsMissing = Boolean(data.data && p.selected && !loaded.has(p.selected))
  const { select } = p
  useEffect(() => {
    if (selectedIsMissing) select()
  }, [selectedIsMissing, select])
  const links = [
    ...new Map(
      records.flatMap((record) =>
        (record.payload.edges ?? []).map((edge) => {
          const link = { ...edge, from: record.entity_id }
          return [linkKey(link), link] as const
        }),
      ),
    ).values(),
  ]
  const outsidePage = links.filter((link) => !loaded.has(link.target)).length
  const kinds = [...new Set(records.map((node) => node.payload.kind))]
  const relations = [...new Set(links.map((link) => link.relation))]
  const activeKind = kinds.includes(kind) ? kind : ''
  const activeRelation = relations.includes(relation) ? relation : ''
  const needle = query.trim().toLowerCase()
  const matches = new Map(
    records
      .filter(
        ({ entity_id, payload }) =>
          (!activeKind || payload.kind === activeKind) &&
          (!needle ||
            payload.body.toLowerCase().includes(needle) ||
            entity_id.toLowerCase().includes(needle)),
      )
      .map((node) => [node.entity_id, node]),
  )
  const matchingLinks = links.filter(
    (link) =>
      matches.has(link.from) &&
      matches.has(link.target) &&
      (!activeRelation || activeRelation === link.relation),
  )
  const connected = new Set(matchingLinks.flatMap((link) => [link.from, link.target]))
  const candidates = new Map([...matches].filter(([id]) => !activeRelation || connected.has(id)))
  const selected = p.selected ? candidates.get(p.selected) : undefined
  const focused = neighborhood && selected !== undefined
  const nearby = focused
    ? new Set([
        selected.entity_id,
        ...matchingLinks
          .filter((link) => atNode(link, selected.entity_id))
          .flatMap((link) => [link.from, link.target]),
      ])
    : undefined
  const nodes = [...candidates.values()].filter((item) => !nearby || nearby.has(item.entity_id))
  const visibleLinks = nearby
    ? matchingLinks.filter((link) => nearby.has(link.from) && nearby.has(link.target))
    : matchingLinks

  return (
    <div className="stack">
      <section className="card">
        <div className="card-title">
          <h2>{t('Memory relationships', 'Связи в памяти')}</h2>
          <button className="button" onClick={p.reload}>
            {t('Refresh graph', 'Обновить граф')}
          </button>
        </div>
        <p className="meta">
          {t(
            'The graph uses returned memory records in this workspace and branch. The search API returns up to 100 records.',
            'Граф использует полученные записи памяти в выбранной области и ветке. API поиска возвращает до 100 записей.',
          )}
        </p>
        <div className="toolbar filters">
          <label>
            {t('Find a node', 'Найти узел')}
            <input
              aria-label={t('Find a node', 'Найти узел')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <label>
            {t('Node category', 'Категория узла')}
            <select
              aria-label={t('Node category', 'Категория узла')}
              value={activeKind}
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
          <label>
            {t('Relationship type', 'Тип связи')}
            <select
              aria-label={t('Relationship type', 'Тип связи')}
              value={activeRelation}
              onChange={(event) => setRelation(event.target.value)}
            >
              <option value="">{t('All relationships', 'Все связи')}</option>
              {relations.map((value) => (
                <option key={value} value={value}>
                  {relationLabel(value, t)}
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
            disabled={!selected}
            onClick={() => setNeighborhood(!focused)}
          >
            {t('One-hop neighborhood', 'Окрестность в один переход')}
          </button>
          {selected && (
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
        {data.error !== undefined ? (
          <ErrorState t={t} error={data.error} retry={p.reload} />
        ) : !data.data ? (
          <Loading t={t} />
        ) : (
          <>
            <div className="graph-summary meta" role="status">
              {t(
                `Showing ${nodes.length} of ${records.length} loaded records · ${visibleLinks.length} relationships`,
                `Показано записей ${nodes.length} из ${records.length} · связей ${visibleLinks.length}`,
              )}
              {outsidePage > 0 && (
                <p>
                  {t(
                    `Relationships with targets outside the loaded records: ${outsidePage}.`,
                    `Связей с целями вне загруженных записей: ${outsidePage}.`,
                  )}
                </p>
              )}
            </div>
            {records.length === limit && limit < maxRecords && (
              <button
                className="button graph-load"
                onClick={() => setLimit(Math.min(limit + requestStep, maxRecords))}
              >
                {t('Load more recent records', 'Загрузить ещё недавние записи')}
              </button>
            )}
            {!nodes.length ? (
              <Empty
                title={
                  records.length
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
                  links={visibleLinks}
                  selected={selected?.entity_id}
                  zoom={zoom}
                  grouped={grouped}
                />
              </>
            ) : (
              <GraphTable p={p} nodes={nodes} links={visibleLinks} selected={selected?.entity_id} />
            )}
          </>
        )}
      </section>
      {selected && (
        <GraphDetails
          key={selected.entity_id}
          id={detailsId}
          p={p}
          node={selected}
          nodes={loaded}
          links={visibleLinks.filter((link) => atNode(link, selected.entity_id))}
        />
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

function graphLayout(nodes: Memory[], grouped: boolean) {
  const positions = new Map<string, Point>()
  const headings: (Point & { kind: string })[] = []
  const groups = new Map<string, Memory[]>()
  let height = padding
  let columns = Math.min(3, nodes.length)
  if (grouped) {
    for (const node of nodes) {
      const group = groups.get(node.payload.kind) ?? []
      group.push(node)
      groups.set(node.payload.kind, group)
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
  nodes: Memory[]
  links: Link[]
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
                aria-label={`${p.t('Select node', 'Выбрать узел')} ${node.payload.body}`}
                style={{ left: point.x, top: point.y, width: nodeWidth, height: nodeHeight }}
                onClick={() => p.select(node)}
              >
                <span>{node.payload.body}</span>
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
  nodes: Memory[]
  links: Link[]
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
                  onClick={() => p.select(node)}
                >
                  {node.payload.body}
                </button>
                <small>
                  {p.label(node.payload.kind)} · {p.label(node.payload.status)}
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
  id,
  node,
  links,
  nodes,
}: {
  p: Props
  id: string
  node: Memory
  links: Link[]
  nodes: Map<string, Memory>
}) {
  const { t } = p
  const [page, setPage] = useState(0)
  const currentPage = Math.min(page, Math.max(0, Math.ceil(links.length / evidencePageSize) - 1))
  const displayed = links.slice(currentPage * evidencePageSize, (currentPage + 1) * evidencePageSize)
  const ids = [
    ...new Set([
      ...node.payload.evidence.map((entry) => entry.message_id),
      ...displayed.map((link) => link.evidence),
    ]),
  ]
  const evidence = useLoad(
    JSON.stringify([p.stream, p.branch, p.refresh, node.entity_id, node.revision, ids]),
    (signal) =>
      ids.length
        ? p.call<{ items: Required<Source>[] }>(
            '/v1/messages/resolve',
            'POST',
            { stream: p.stream, branch: p.branch, message_ids: ids },
            undefined,
            signal,
          )
        : undefined,
  )
  const resolved = new Map(evidence.data?.items.map((source) => [source.message_id, source]))
  function citation(id: string, relation: boolean) {
    const source = resolved.get(id)
    const title = relation
      ? t('Open relationship evidence', 'Открыть доказательство связи')
      : t('Open record source', 'Открыть источник записи')
    return source ? (
      <button className="button" aria-label={`${title} ${id}`} onClick={() => p.open(source)}>
        <MessageSquare size={14} />
        {relation ? t('Open evidence', 'Открыть доказательство') : title} <code>{short(id)}</code>
      </button>
    ) : evidence.data ? (
      <span className="meta">{t('Source unavailable', 'Источник недоступен')}</span>
    ) : null
  }
  return (
    <section id={id} className="card" aria-label={t('Selected node', 'Выбранный узел')} tabIndex={-1}>
      <div className="card-title">
        <h2>{t('Selected node', 'Выбранный узел')}</h2>
        <code>
          {node.entity_id} · r{node.revision}
        </code>
      </div>
      <p className="memory-body">{node.payload.body}</p>
      <div className="meta">
        {p.label(node.payload.kind)} · {p.label(node.payload.status)}
      </div>
      {evidence.error !== undefined ? (
        <ErrorState t={t} error={evidence.error} retry={p.reload} />
      ) : ids.length > 0 && !evidence.data ? (
        <Loading t={t} />
      ) : (
        <div className="evidence">
          {[...new Set(node.payload.evidence.map((item) => item.message_id))].map((id) => (
            <div key={id}>{citation(id, false)}</div>
          ))}
        </div>
      )}
      {links.length ? (
        <>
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
                {displayed.map((link) => {
                  const outgoing = link.from === node.entity_id
                  const neighbor = nodes.get(outgoing ? link.target : link.from)!
                  return (
                    <tr key={linkKey(link)}>
                      <td>
                        <button className="text-button" onClick={() => p.select(neighbor)}>
                          {neighbor.payload.body}
                        </button>
                      </td>
                      <td>
                        <small>
                          {outgoing ? <ArrowUp size={13} /> : <ArrowDown size={13} />}{' '}
                          {outgoing ? t('Outgoing', 'Исходящая') : t('Incoming', 'Входящая')}
                        </small>
                        {relationLabel(link.relation, t)}
                      </td>
                      <td>{citation(link.evidence, true)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {links.length > evidencePageSize && (
            <div className="toolbar">
              <button
                className="button"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                {t('Previous relationships', 'Предыдущие связи')}
              </button>
              <span className="meta">
                {currentPage + 1} / {Math.ceil(links.length / evidencePageSize)}
              </span>
              <button
                className="button"
                disabled={(currentPage + 1) * evidencePageSize >= links.length}
                onClick={() => setPage(currentPage + 1)}
              >
                {t('Next relationships', 'Следующие связи')} <ArrowRight size={14} />
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="meta graph-summary">
          {t(
            'No relationships for this record in the current view.',
            'В текущем представлении у записи нет связей.',
          )}
        </p>
      )}
    </section>
  )
}
