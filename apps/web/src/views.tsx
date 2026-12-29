import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleDot,
  Copy,
  Database,
  Folder,
  GitCommit,
  Lock,
  MessageSquare,
  Monitor,
  Pin,
  Plus,
  Search as SearchIcon,
  Sparkles,
} from 'lucide-react'
import {
  ApiError,
  kinds,
  metadata,
  statuses,
  useLoad,
  type Analytics,
  type Capabilities,
  type Conversation,
  type Device,
  type ExportFormat,
  type ExportPreview,
  type ExportSelection,
  type GraphCitation,
  type Handoff,
  type Memory,
  type Message,
  type Packet,
  type Page,
  type Payload,
  type Requester,
  type Search,
  type Source,
} from './api'
import { AppearanceStatus, defaults, type AppearanceSync } from './appearance'
import { CustomTheme } from './custom-theme'
import { DeviceSync } from './device-sync'
import { KnowledgeGraph } from './knowledge-graph'
import { Empty, ErrorState, Layer, type SettingsValue, type Translate } from './main'
import { StorageChart } from './storage-chart'
import { RevisionComparison } from './timeline'

export type View =
  | 'overview'
  | 'search'
  | 'conversations'
  | 'memory'
  | 'graph'
  | 'timeline'
  | 'projects'
  | 'devices'
  | 'activity'
  | 'inspector'
  | 'analytics'
  | 'integrations'
  | 'backups'
  | 'diagnostics'
  | 'settings'
export type Selection =
  | { kind: 'source'; id: string; message?: string; back?: View }
  | { kind: 'memory'; item: Memory }
  | { kind: 'graph-node'; id: string }
  | { kind: 'context'; id: string }
  | { kind: 'context-draft'; id: string; message?: string }
type Props = {
  t: Translate
  call: Requester
  scope: string
  branch: string
  setBranch: (branch: string) => void
  view: View
  query: string
  setQuery: (query: string) => void
  selection: Selection | null
  setSelection: (selection: Selection | null) => void
  navigate: (view: View) => void
  selectScope: (scope: string) => void
  projectIds?: string[]
  projectError?: unknown
  refresh: number
  reload: () => void
  sample: boolean
  settings: SettingsValue
  appearanceSync: AppearanceSync
  setSettings: (settings: SettingsValue) => void
  online: boolean
}
const url = (path: string, values: Record<string, string>) => `/v1/${path}?${new URLSearchParams(values)}`
const short = (id: string) => (id.length > 23 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id)
const date = (value: string | null | undefined, t: Translate) =>
  value
    ? new Date(value).toLocaleString(t('en', 'ru'), { dateStyle: 'medium', timeStyle: 'short' })
    : t('No data', 'Нет данных')
const key = (props: Props, label = '') => JSON.stringify([props.scope, props.branch, props.refresh, label])
const read = <T,>(p: Props, path: string, signal?: AbortSignal) =>
  p.call<T>(path, 'GET', undefined, undefined, signal)
const loadSearch = (p: Props, signal: AbortSignal, query = '') =>
  p.call<Search>(
    '/v1/search',
    'POST',
    { stream: p.scope, branch: p.branch, limit: 100, ...(query && { query }) },
    undefined,
    signal,
  )
function source(p: Props, item: Source, branch?: string) {
  if (!item.conversation_id) return
  if (branch) p.setBranch(branch)
  p.navigate('conversations')
  p.setSelection({ kind: 'source', id: item.conversation_id, message: item.message_id, back: p.view })
}
function Loading({ t }: { t: Translate }) {
  return (
    <div className="notice" role="status">
      {t('Loading…', 'Загрузка…')}
    </div>
  )
}
function Result<T>({
  data,
  error,
  p,
  children,
}: {
  data?: T
  error?: unknown
  p: Props
  children: (value: T) => ReactNode
}) {
  if (error !== undefined) return <ErrorState t={p.t} error={error} retry={p.reload} />
  return data === undefined ? <Loading t={p.t} /> : <>{children(data)}</>
}
function Card({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="card">
      <div className="card-title">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}
function readText(text: string) {
  return text.split(/```[^\n]*\n([\s\S]*?)```/g).map((part, index) =>
    index % 2 ? (
      <pre key={index}>
        <code>{part.trimEnd()}</code>
      </pre>
    ) : (
      <div key={index} className="message-text">
        {part}
      </div>
    ),
  )
}
function download(name: string, value: string, type = 'text/plain;charset=utf-8') {
  const object = URL.createObjectURL(new Blob([value], { type }))
  const anchor = document.createElement('a')
  anchor.href = object
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(object), 1000)
}
function rankingReason(value: string, t: Translate) {
  const reasons: Record<string, string> = {
    recent: t('Recent or pinned record', 'Недавняя или закреплённая запись'),
    fts5: t('Full-text terms matched', 'Совпали слова в полнотекстовом поиске'),
    vector: t('Local semantic match', 'Смысловое совпадение в локальном индексе'),
    exact: t('Exact query in the record', 'Запись содержит точный запрос'),
    pin: t('Pinned record', 'Закреплённая запись'),
    branch: t('Matches the branch', 'Совпадает ветка'),
    worktree: t('Matches the worktree', 'Совпадает рабочее дерево'),
    'matching verified head': t('Verified at the requested revision', 'Проверено на запрошенной ревизии'),
    'verification for another snapshot': t(
      'Verification refers to another snapshot',
      'Проверка относится к другому снимку',
    ),
    candidate: t('Active task candidate', 'Возможная активная задача'),
    'active task': t('Active task', 'Активная задача'),
    'abbreviated task': t('Shortened to fit the budget', 'Задача сокращена до размера бюджета'),
    budget: t('Exceeds the remaining budget', 'Не помещается в оставшийся бюджет'),
  }
  return reasons[value] ?? value
}

function searchMode(value: string, t: Translate) {
  if (value === 'hybrid') return t('Hybrid search', 'Гибридный поиск')
  if (value === 'fts5') return t('Full-text search', 'Полнотекстовый поиск')
  return value === 'recent' ? t('Recent records', 'Недавние записи') : value
}

function searchFallback(value: string, t: Translate) {
  const reasons: Record<string, string> = {
    'sqlite-vec unavailable': t('The vector index is unavailable.', 'Векторный индекс недоступен.'),
    'invalid local embedding': t(
      'The local index could not encode this query.',
      'Локальный индекс не смог обработать запрос.',
    ),
    'no compatible vector matches': t(
      'The local vector index found no compatible matches.',
      'В локальном векторном индексе нет совместимых совпадений.',
    ),
    'local model not configured': t(
      'A local semantic model is unavailable.',
      'Локальная смысловая модель недоступна.',
    ),
  }
  return reasons[value] ?? value
}
function label(value: string, t: Translate) {
  const ru: Record<string, string> = {
    verified: 'Проверено',
    user_stated: 'Указано владельцем',
    observed: 'Наблюдение',
    inferred: 'Вывод',
    unverified: 'Не проверено',
    outdated: 'Устарело',
    conflicted: 'Конфликт',
    preference: 'Предпочтение',
    instruction: 'Инструкция',
    fact: 'Факт',
    environment: 'Окружение',
    architecture: 'Архитектура',
    decision: 'Решение',
    relationship: 'Связь',
    task: 'Задача',
    progress: 'Ход работ',
    problem: 'Проблема',
    solution: 'Решение проблемы',
    mistake: 'Ошибка',
    owner: 'Владелец',
    user: 'Пользователь',
    assistant: 'Ассистент',
    system: 'Система',
    tool: 'Инструмент',
    developer: 'Разработчик',
    prepared: 'Подготовлено',
    sent: 'Отправлено',
    acknowledged: 'Подтверждено',
    in_progress: 'В работе',
    blocked: 'Заблокировано',
    done: 'Завершено',
  }
  return t(value.replaceAll('_', ' '), ru[value] ?? value)
}

export function Workbench(p: Props) {
  switch (p.view) {
    case 'overview':
      return <Overview {...p} />
    case 'search':
      return <SearchView {...p} />
    case 'conversations':
      return <Conversations {...p} />
    case 'graph':
      return <Graph {...p} />
    case 'memory':
    case 'timeline':
      return <Memories {...p} />
    case 'projects':
      return <Projects {...p} />
    case 'devices':
    case 'activity':
      return <Devices {...p} />
    case 'inspector':
      return <Inspector {...p} />
    case 'analytics':
      return <AnalyticsView {...p} />
    case 'backups':
      return <Backups {...p} />
    case 'integrations':
    case 'diagnostics':
      return <Diagnostics {...p} />
    case 'settings':
      return <Appearance {...p} />
  }
}

function Overview(p: Props) {
  const { t } = p
  const handoffs = useLoad(key(p), (signal) =>
    read<Handoff[]>(p, url('handoffs', { stream: p.scope, branch: p.branch }), signal),
  )
  const recent = useLoad(key(p), (signal) => loadSearch(p, signal))
  const conversations = useLoad(key(p), (signal) =>
    read<Page<Conversation>>(
      p,
      url('conversations', { stream: p.scope, branch: p.branch, limit: '100' }),
      signal,
    ),
  )
  const devices = useLoad(key(p), (signal) => read<Device[]>(p, '/v1/devices', signal))
  return (
    <div className="stack">
      <div className="metrics">
        <button className="metric card" onClick={() => p.navigate('conversations')}>
          <MessageSquare size={18} />
          <span>{t('Conversations', 'Диалоги')}</span>
          <strong>
            {conversations.data
              ? `${conversations.data.items.length}${conversations.data.cursor ? '+' : ''}`
              : '—'}
          </strong>
        </button>
        <button className="metric card" onClick={() => p.navigate('memory')}>
          <Database size={18} />
          <span>{t('Available memory', 'Доступная память')}</span>
          <strong>
            {recent.data
              ? `${recent.data.memories.hits.length}${recent.data.memories.hits.length === 100 ? '+' : ''}`
              : '—'}
          </strong>
        </button>
        <button className="metric card" onClick={() => p.navigate('devices')}>
          <Monitor size={18} />
          <span>{t('Authorized devices', 'Устройства с доступом')}</span>
          <strong>{devices.data?.filter((item) => !item.revoked_at).length ?? '—'}</strong>
        </button>
      </div>
      {(conversations.error !== undefined || devices.error !== undefined) && (
        <ErrorState t={t} error={conversations.error ?? devices.error} retry={p.reload} />
      )}
      <Card
        title={t('Continue work', 'Продолжить работу')}
        aside={
          <button className="button" onClick={() => p.navigate('inspector')}>
            {t('Prepare context', 'Подготовить контекст')} <ArrowRight size={14} />
          </button>
        }
      >
        <Result p={p} {...handoffs}>
          {(items) =>
            items.length ? (
              items.map((item) => (
                <article className="handoff" key={item.entity_id}>
                  <GitCommit size={21} />
                  <div>
                    <div className="meta">
                      <span className="badge">{label(item.payload.lifecycle ?? 'in_progress', t)}</span>{' '}
                      <code>{item.payload.branch}</code>
                    </div>
                    <h3>{item.payload.goal}</h3>
                    <p>{item.payload.next}</p>
                    {item.payload.pending.length > 0 && (
                      <ul>
                        {item.payload.pending.map((entry, index) => (
                          <li key={index}>{entry}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </article>
              ))
            ) : (
              <Empty
                title={t('No active handoffs on this branch', 'В этой ветке нет активных передач задачи')}
              />
            )
          }
        </Result>
      </Card>
      <Card
        title={t('Recent memory', 'Последние записи памяти')}
        aside={
          <button className="button" onClick={() => p.navigate('memory')}>
            {t('View memory', 'Открыть память')} <ArrowRight size={14} />
          </button>
        }
      >
        <Result p={p} {...recent}>
          {(result) =>
            result.memories.hits.length ? (
              result.memories.hits.slice(0, 5).map((item) => (
                <button
                  className="record"
                  key={item.entity_id}
                  onClick={() => {
                    p.navigate('memory')
                    p.setSelection({ kind: 'memory', item })
                  }}
                >
                  <BookOpen size={17} />
                  <div>
                    <strong>{item.payload.body}</strong>
                    <small>
                      {label(item.payload.kind, t)} · {label(item.payload.status, t)}
                    </small>
                  </div>
                  <ChevronRight size={16} />
                </button>
              ))
            ) : (
              <Empty title={t('No memory available', 'Нет доступных записей памяти')} />
            )
          }
        </Result>
      </Card>
    </div>
  )
}

function SearchView(p: Props) {
  const { t } = p
  const [draft, setDraft] = useState(p.query)
  const [model, setModel] = useState('')
  const [status, setStatus] = useState('')
  const [since, setSince] = useState('')
  const [ask, setAsk] = useState(false)
  const query = p.query.trim()
  const result = useLoad(key(p, query), (signal) => (query ? loadSearch(p, signal, query) : undefined))
  function submit(event: FormEvent) {
    event.preventDefault()
    p.setQuery(draft.trim())
    p.reload()
  }
  return (
    <div className="stack">
      <Card title={t('Search workspace', 'Поиск в рабочей области')}>
        <form className="toolbar" onSubmit={submit}>
          <label className="sr-only" htmlFor="query">
            {t('Search query', 'Поисковый запрос')}
          </label>
          <input
            id="query"
            value={draft}
            maxLength={512}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t('Search in English or Russian', 'Поиск на русском или английском')}
          />
          <button className="button primary">
            <SearchIcon size={16} />
            {t('Search', 'Найти')}
          </button>
        </form>
        <div className="toolbar filters">
          <label>
            {t('Model', 'Модель')}
            <input
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder={t('Any', 'Любая')}
            />
          </label>
          <label>
            {t('Memory status', 'Статус памяти')}
            <select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">{t('Any', 'Любой')}</option>
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {label(value, t)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Messages since', 'Сообщения с')}
            <input type="date" value={since} onChange={(event) => setSince(event.target.value)} />
          </label>
          <button className="button" disabled={!query} onClick={() => setAsk(!ask)} aria-pressed={ask}>
            <Sparkles size={16} />
            Ask Memory
          </button>
        </div>
      </Card>
      {query ? (
        <Result p={p} {...result}>
          {(data) => {
            const messages = data.messages.filter(
              (item) =>
                (!model || metadata(item).model?.toLowerCase().includes(model.toLowerCase())) &&
                (!since || (metadata(item).occurred_at ?? '') >= since),
            )
            const hits = data.memories.hits.filter(
              (item) =>
                (!status || item.payload.status === status) &&
                (!model || item.payload.model?.toLowerCase().includes(model.toLowerCase())),
            )
            const memoryCount = `${hits.length} memory ${hits.length === 1 ? 'record' : 'records'}`
            const messageCount = `${messages.length} ${messages.length === 1 ? 'message' : 'messages'}`
            return (
              <>
                <Card
                  title={ask ? t('Cited memory excerpts', 'Цитаты из памяти') : t('Matches', 'Совпадения')}
                  aside={<span className="badge">{searchMode(data.memories.mode, t)}</span>}
                >
                  {ask && (
                    <p className="meta">
                      {t(
                        'The panel shows retrieved excerpts and their citations.',
                        'Панель показывает найденные выдержки и ссылки на их источники.',
                      )}
                    </p>
                  )}
                  {hits.length || (!ask && messages.length) ? (
                    <>
                      <div className="meta">
                        {t(
                          `${memoryCount} · ${messageCount} in the returned page`,
                          `В полученном списке: записей памяти ${hits.length}, сообщений ${messages.length}`,
                        )}
                      </div>
                      {hits.map((item) => (
                        <article className="search-hit" key={item.entity_id}>
                          <button
                            className="text-button"
                            onClick={() => {
                              p.navigate('memory')
                              p.setSelection({ kind: 'memory', item })
                            }}
                          >
                            {item.payload.body}
                          </button>
                          <div className="meta">
                            {label(item.payload.kind, t)} · {label(item.payload.status, t)} · r{item.revision}
                          </div>
                          <Evidence p={p} list={item.payload.evidence} />
                          <details className="explanation">
                            <summary>{t('Why this result?', 'Почему в выдаче?')}</summary>
                            <ul>
                              {item.reasons.map((reason) => (
                                <li key={reason}>{rankingReason(reason, t)}</li>
                              ))}
                            </ul>
                            <p className="meta">
                              {t('Ranking score', 'Оценка ранжирования')}{' '}
                              {new Intl.NumberFormat(t('en', 'ru'), { maximumFractionDigits: 4 }).format(
                                item.score,
                              )}
                            </p>
                          </details>
                        </article>
                      ))}
                      {!ask &&
                        messages.map((item) => (
                          <article className="search-hit" key={item.id}>
                            <div className="meta">
                              {t('FTS5 phrase match', 'Совпадение фразы FTS5')} ·{' '}
                              {metadata(item).model ?? t('Model unknown', 'Модель неизвестна')} ·{' '}
                              {date(metadata(item).occurred_at, t)}
                            </div>
                            <div className="message-text">{item.redacted_text}</div>
                            <Evidence
                              p={p}
                              list={[{ message_id: item.id, conversation_id: item.conversation_id }]}
                            />
                          </article>
                        ))}
                    </>
                  ) : (
                    <Empty title={t('No matching records', 'Совпадений нет')} />
                  )}
                  {data.memories.fallback && (
                    <p className="meta">{searchFallback(data.memories.fallback, t)}</p>
                  )}
                </Card>
              </>
            )
          }}
        </Result>
      ) : (
        <Empty title={t('Find a decision or a conversation', 'Найдите решение или диалог')} />
      )}
    </div>
  )
}

function Evidence({
  p,
  list,
  open = (item) => source(p, item),
}: {
  p: Props
  list: Source[]
  open?: (item: Source) => void
}) {
  const missing = [...new Set(list.filter((item) => !item.conversation_id).map((item) => item.message_id))]
  const resolved = useLoad(key(p, JSON.stringify(missing)), (signal) =>
    missing.length
      ? p.call<{ items: Required<Source>[] }>(
          '/v1/messages/resolve',
          'POST',
          { stream: p.scope, branch: p.branch, message_ids: missing },
          undefined,
          signal,
        )
      : undefined,
  )
  const unique = [...new Map(list.map((item) => [item.message_id, item])).values()]
  return (
    <div className="evidence">
      {unique.map((item) => {
        const entry = item.conversation_id
          ? item
          : resolved.data?.items.find((result) => result.message_id === item.message_id)
        return entry ? (
          <button
            className="button"
            key={entry.message_id}
            onClick={() => open(entry)}
            aria-label={`${p.t('Open source', 'Открыть источник')} ${entry.message_id}`}
          >
            <MessageSquare size={14} />
            {p.t('Open source', 'Открыть источник')} <code>{short(entry.message_id)}</code>
          </button>
        ) : (
          <span className="badge" key={item.message_id}>
            {resolved.data || resolved.error
              ? p.t('Source unavailable', 'Источник недоступен')
              : p.t('Locating source…', 'Поиск источника…')}{' '}
            <code>{short(item.message_id)}</code>
          </span>
        )
      })}
    </div>
  )
}

function Conversations(p: Props) {
  const { t, selection } = p
  const selected = selection?.kind === 'source' ? selection : null
  return selected ? <Thread key={selected.id} p={p} chosen={selected} /> : <ConversationList {...p} />
}

function ConversationList(p: Props) {
  const { t } = p
  const [cursor, setCursor] = useState('')
  const page = useLoad(key(p, cursor), (signal) =>
    read<Page<Conversation>>(
      p,
      url('conversations', { stream: p.scope, branch: p.branch, ...(cursor && { cursor }) }),
      signal,
    ),
  )
  return (
    <Card title={t('Conversation history', 'История диалогов')}>
      <Result p={p} {...page}>
        {(data) =>
          data.items.length ? (
            <>
              {data.items.map((item) => (
                <button
                  className="record"
                  key={item.conversation_id}
                  onClick={() => p.setSelection({ kind: 'source', id: item.conversation_id })}
                >
                  <MessageSquare size={18} />
                  <div>
                    <strong>
                      <code>{short(item.conversation_id)}</code>
                    </strong>
                    <small>
                      {item.messages} {t('messages', 'сообщений')}
                    </small>
                  </div>
                  <ChevronRight size={16} />
                </button>
              ))}
              <div className="toolbar">
                {cursor && (
                  <button className="button" onClick={() => setCursor('')}>
                    {t('First page', 'Первая страница')}
                  </button>
                )}
                {data.cursor && (
                  <button className="button" onClick={() => setCursor(data.cursor!)}>
                    {t('Next page', 'Следующая страница')}
                  </button>
                )}
              </div>
            </>
          ) : (
            <Empty title={t('No conversations in this workspace', 'В этой области нет диалогов')} />
          )
        }
      </Result>
    </Card>
  )
}

function Thread({
  p,
  chosen,
  embedded = false,
}: {
  p: Props
  chosen: Extract<Selection, { kind: 'source' }>
  embedded?: boolean
}) {
  const { t } = p
  const [cursor, setCursor] = useState('')
  const [copied, setCopied] = useState('')
  const [copyError, setCopyError] = useState(false)
  const target = useRef<HTMLElement>(null)
  const page = useLoad(key(p, cursor), async (signal) => {
    let next = cursor
    do {
      const page = await read<Page<Message>>(
        p,
        url(`conversations/${encodeURIComponent(chosen.id)}/messages`, {
          stream: p.scope,
          branch: p.branch,
          limit: '100',
          ...(next && { cursor: next }),
        }),
        signal,
      )
      if (cursor || !chosen.message || page.items.some((item) => item.id === chosen.message) || !page.cursor)
        return page
      next = page.cursor
    } while (next)
    throw new ApiError(404, 'source_unavailable')
  })
  useEffect(() => {
    if (target.current) {
      target.current.scrollIntoView({ block: 'center' })
      target.current.focus({ preventScroll: true })
    }
  }, [page.data])
  return (
    <div className="stack">
      {!embedded && (
        <button
          className="button self-start"
          onClick={() => (chosen.back ? p.navigate(chosen.back) : p.setSelection(null))}
        >
          <ArrowLeft size={16} />
          {t('Back', 'Назад')}
        </button>
      )}
      <Card
        title={
          page.data?.items.map(metadata).find((item) => item.title)?.title ?? t('Conversation', 'Диалог')
        }
        aside={<code>{short(chosen.id)}</code>}
      >
        <Result {...page} p={p}>
          {(data) => (
            <>
              {chosen.message && !cursor && !data.items.some((item) => item.id === chosen.message) && (
                <div className="notice" role="status">
                  {t(
                    'The requested source message is unavailable.',
                    'Запрошенное исходное сообщение недоступно.',
                  )}
                </div>
              )}
              {copyError && (
                <div className="notice" role="status">
                  {t('Clipboard unavailable.', 'Буфер обмена недоступен.')}
                </div>
              )}
              {data.items.length ? (
                <>
                  {data.items.map((message) => {
                    const info = metadata(message)
                    const highlighted = chosen.message === message.id
                    return (
                      <article
                        className={`message ${highlighted ? 'highlighted' : ''}`}
                        key={message.id}
                        ref={highlighted ? target : undefined}
                        tabIndex={highlighted ? -1 : undefined}
                        aria-label={`${t('Message', 'Сообщение')} ${short(message.id)}`}
                      >
                        <div className="message-head">
                          <strong>{label(info.role ?? t('Unknown role', 'Роль неизвестна'), t)}</strong>
                          <small>
                            {[info.source, info.model, date(info.occurred_at, t)].filter(Boolean).join(' · ')}
                          </small>
                          <button
                            className="icon"
                            aria-label={t('Copy message', 'Копировать сообщение')}
                            onClick={() => {
                              setCopyError(false)
                              void navigator.clipboard
                                .writeText(message.redacted_text)
                                .then(() => setCopied(message.id))
                                .catch(() => setCopyError(true))
                            }}
                          >
                            {copied === message.id ? <Check size={16} /> : <Copy size={16} />}
                          </button>
                        </div>
                        {info.parent_id && (
                          <div className="meta">
                            {t('Parent', 'Родительское сообщение')} <code>{short(info.parent_id)}</code>
                          </div>
                        )}
                        {readText(message.redacted_text)}
                      </article>
                    )
                  })}
                  <div className="toolbar">
                    {!embedded && (
                      <>
                        <button
                          className="button"
                          onClick={() =>
                            download('conversation-page.json', JSON.stringify(data.items, null, 2))
                          }
                        >
                          <ArrowDownToLine size={16} />
                          {t('Export this page', 'Экспорт страницы')}
                        </button>
                        <button
                          className="button"
                          onClick={() => {
                            p.navigate('inspector')
                            p.setSelection({ kind: 'context-draft', id: chosen.id, message: chosen.message })
                          }}
                        >
                          {t('Build context from this conversation', 'Собрать контекст из диалога')}
                        </button>
                      </>
                    )}
                    {data.cursor && (
                      <button className="button" onClick={() => setCursor(data.cursor!)}>
                        {t('Next page', 'Следующая страница')}
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <Empty title={t('No messages found', 'Сообщения не найдены')} />
              )}
            </>
          )}
        </Result>
      </Card>
    </div>
  )
}

function Graph(p: Props) {
  const [opened, setOpened] = useState<{ scope: string; item: GraphCitation }>()
  const scope = key(p)
  const citation = opened?.scope === scope ? opened.item : undefined
  const selected = p.selection?.kind === 'graph-node' ? p.selection.id : undefined
  return (
    <>
      <KnowledgeGraph
        key={JSON.stringify([p.scope, p.branch])}
        t={p.t}
        label={(value) => label(value, p.t)}
        call={p.call}
        stream={p.scope}
        branch={p.branch}
        refresh={p.refresh}
        reload={p.reload}
        selected={selected}
        select={(id) => p.setSelection(id ? { kind: 'graph-node', id } : null)}
        open={(item) => setOpened({ scope, item })}
      />
      {citation && (
        <Layer title={p.t('Source message', 'Исходное сообщение')} close={() => setOpened(undefined)}>
          <GraphEvidence p={p} citation={citation} />
        </Layer>
      )}
    </>
  )
}

function GraphEvidence({ p, citation }: { p: Props; citation: GraphCitation }) {
  const { t } = p
  const [retry, setRetry] = useState(0)
  const article = useRef<HTMLElement>(null)
  const result = useLoad(key(p, JSON.stringify([citation, retry])), (signal) =>
    p.call<Message>(
      '/v1/graph/evidence',
      'POST',
      { stream: p.scope, branch: p.branch, ...citation },
      undefined,
      signal,
    ),
  )
  useEffect(() => article.current?.focus({ preventScroll: true }), [result.data])
  if (result.error instanceof ApiError && result.error.code === 'graph_source_unavailable')
    return <Empty title={t('Source unavailable', 'Источник недоступен')} />
  if (result.error !== undefined)
    return <ErrorState t={t} error={result.error} retry={() => setRetry(retry + 1)} />
  if (!result.data) return <Loading t={t} />
  const message = result.data
  const info = metadata(message)
  return (
    <article
      className="message highlighted"
      tabIndex={-1}
      ref={article}
      aria-label={`${t('Message', 'Сообщение')} ${short(message.id)}`}
    >
      <div className="message-head">
        <strong>{label(info.role ?? t('Unknown role', 'Роль неизвестна'), t)}</strong>
        <small>{[info.source, info.model, date(info.occurred_at, t)].filter(Boolean).join(' · ')}</small>
      </div>
      {readText(message.redacted_text)}
    </article>
  )
}

function Memories(p: Props) {
  const { t } = p
  const data = useLoad(key(p), (signal) => loadSearch(p, signal))
  const [filter, setFilter] = useState('')
  const [status, setStatus] = useState('')
  const [edit, setEdit] = useState<Memory | 'new' | null>(null)
  const item = p.selection?.kind === 'memory' ? p.selection.item : null
  const historical = p.view === 'timeline'
  const historyVisible = data.data?.memories.hits.some((candidate) => candidate.entity_id === item?.entity_id)
  const historyRegion = useRef<HTMLDivElement>(null)
  const historyEntity = historical ? item?.entity_id : undefined
  useEffect(() => {
    if (historyEntity) historyRegion.current?.focus()
  }, [historyEntity])
  return (
    <div className="stack">
      {historical && (
        <div className="historical history-banner">
          <div>
            <strong>{t('Historical view', 'Исторический режим')}</strong>
            <p className="meta">
              {t(
                'Revision snapshots show recorded history for the selected branch.',
                'Снимки версий показывают историю выбранной ветки.',
              )}
            </p>
          </div>
          <button className="button" onClick={p.reload}>
            {t('Refresh history', 'Обновить историю')}
          </button>
        </div>
      )}
      {item && historical && (
        <div ref={historyRegion} tabIndex={-1} hidden={data.error !== undefined}>
          <Card title={t('Revision history', 'История версий')} aside={<code>{item.entity_id}</code>}>
            <MemoryHistory key={item.entity_id} p={p} entity={item.entity_id} visible={historyVisible} />
          </Card>
        </div>
      )}
      {item && !historical && (
        <MemoryDetail
          key={`${item.entity_id}:${item.revision}`}
          p={p}
          item={item}
          edit={() => setEdit(item)}
        />
      )}
      <Card
        title={
          historical
            ? t('Choose a record to review revisions', 'Выберите запись для просмотра версий')
            : t('Memory records', 'Записи памяти')
        }
        aside={
          p.view === 'memory' &&
          !p.sample && (
            <button className="button primary" onClick={() => setEdit('new')}>
              <Plus size={16} />
              {t('New record', 'Новая запись')}
            </button>
          )
        }
      >
        <div className="toolbar filters">
          <label>
            {t('Filter available records', 'Фильтр доступных записей')}
            <input value={filter} onChange={(event) => setFilter(event.target.value)} />
          </label>
          <label>
            {t('Status', 'Статус')}
            <select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">{t('Any', 'Любой')}</option>
              {statuses.map((value) => (
                <option value={value} key={value}>
                  {label(value, t)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <Result p={p} {...data}>
          {(result) => {
            const entries = result.memories.hits.filter(
              (entry) =>
                entry.payload.body.toLowerCase().includes(filter.toLowerCase()) &&
                (!status || entry.payload.status === status),
            )
            if (!entries.length)
              return <Empty title={t('No matching memory records', 'Подходящих записей памяти нет')} />
            return (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('Record', 'Запись')}</th>
                      <th>{t('Status', 'Статус')}</th>
                      <th>{t('Revision', 'Версия')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr key={entry.entity_id}>
                        <td>
                          <button
                            className="text-button"
                            aria-pressed={historical ? item?.entity_id === entry.entity_id : undefined}
                            onClick={() => p.setSelection({ kind: 'memory', item: entry })}
                          >
                            {entry.payload.body}
                          </button>
                          <small>
                            {label(entry.payload.kind, t)}{' '}
                            {entry.payload.pinned && <Pin size={13} aria-label={t('Pinned', 'Закреплено')} />}{' '}
                            {entry.payload.locked && (
                              <Lock size={13} aria-label={t('Locked', 'Заблокировано')} />
                            )}
                          </small>
                        </td>
                        <td>
                          <span className="badge">{label(entry.payload.status, t)}</span>
                        </td>
                        <td>
                          <code>r{entry.revision}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }}
        </Result>
      </Card>
      {edit && <MemoryEditor p={p} item={edit === 'new' ? null : edit} close={() => setEdit(null)} />}
    </div>
  )
}

function MemoryHistory({ p, entity, visible }: { p: Props; entity: string; visible: boolean | undefined }) {
  const [opened, setOpened] = useState<{ item: Required<Source>; refresh: number }>()
  const citation = visible && opened?.refresh === p.refresh ? opened.item : undefined
  return (
    <>
      <RevisionComparison
        t={p.t}
        label={(value) => label(value, p.t)}
        call={p.call}
        stream={p.scope}
        branch={p.branch}
        entity={entity}
        refresh={p.refresh}
        visible={visible}
        reload={p.reload}
        open={(item) => setOpened({ item, refresh: p.refresh })}
      />
      {citation && (
        <Layer title={p.t('Source message', 'Исходное сообщение')} close={() => setOpened(undefined)}>
          <Thread
            p={p}
            embedded
            chosen={{ kind: 'source', id: citation.conversation_id, message: citation.message_id }}
          />
        </Layer>
      )}
    </>
  )
}

function MemoryDetail({ p, item, edit }: { p: Props; item: Memory; edit: () => void }) {
  const { t } = p
  const [show, setShow] = useState(false)
  return (
    <Card
      title={t('Memory details', 'Сведения о записи')}
      aside={<span className="badge">r{item.revision}</span>}
    >
      <p className="memory-body">{item.payload.body}</p>
      <div className="meta">
        {label(item.payload.kind, t)} · {label(item.payload.status, t)}
        {item.payload.pinned && ` · ${t('Pinned', 'Закреплено')}`}
        {item.payload.locked && ` · ${t('Locked', 'Заблокировано')}`}
      </div>
      {item.payload.reason && <p>{item.payload.reason}</p>}
      {item.payload.verification && (
        <div className="notice">
          <code>{item.payload.verification.command}</code>
          <span>
            {item.payload.verification.result} · {item.payload.verification.head}
          </span>
        </div>
      )}
      <Evidence p={p} list={item.payload.evidence} />
      <div className="toolbar">
        {!p.sample && p.view === 'memory' && (
          <button className="button primary" onClick={edit}>
            {t('Edit record', 'Изменить запись')}
          </button>
        )}
        <button className="button" onClick={() => setShow(!show)} aria-pressed={show}>
          {t('Versions', 'Версии')}
        </button>
        <button
          className="button"
          onClick={() => download('memory-record.json', JSON.stringify(item, null, 2))}
        >
          <ArrowDownToLine size={16} />
          {t('Export record', 'Экспорт записи')}
        </button>
      </div>
      {show && (
        <div className="historical">
          <h3>{t('Revision history', 'История версий')}</h3>
          <MemoryHistory p={p} entity={item.entity_id} visible />
        </div>
      )}
    </Card>
  )
}

function MemoryEditor({ p, item, close }: { p: Props; item: Memory | null; close: () => void }) {
  const { t } = p
  const [body, setBody] = useState(item?.payload.body ?? '')
  const [kind, setKind] = useState(item?.payload.kind ?? 'fact')
  const [reason, setReason] = useState(item?.payload.reason ?? '')
  const [message, setMessage] = useState('')
  const [conversation, setConversation] = useState('')
  const [pinned, setPinned] = useState(item?.payload.pinned ?? false)
  const [locked, setLocked] = useState(item?.payload.locked ?? false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const pending = useRef<{ payload: string; id: string; operation: string }>(null)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const payload: Payload = {
      kind,
      status: 'user_stated',
      evidence: [{ message_id: message, ...(conversation && { conversation_id: conversation }) }],
      ...item?.payload,
      body: body.trim(),
      pinned,
      locked,
    }
    payload.kind = kind
    if (reason.trim()) payload.reason = reason.trim()
    else delete payload.reason
    if (item && body.trim() !== item.payload.body) {
      payload.status = 'user_stated'
      delete payload.verification
    }
    const serialized = JSON.stringify(payload)
    if (pending.current?.payload !== serialized)
      pending.current = {
        payload: serialized,
        id: item?.entity_id ?? crypto.randomUUID(),
        operation: crypto.randomUUID(),
      }
    const { id, operation } = pending.current
    setBusy(true)
    setError(undefined)
    try {
      const result = await p.call<{ outcome: string; revision?: number; code?: string }>(
        item ? `/v1/memories/${encodeURIComponent(id)}` : '/v1/memories',
        item ? 'PATCH' : 'POST',
        { stream: p.scope, base_rev: item?.revision ?? null, entity_id: id, op_id: operation, payload },
        item ? { 'if-match': `"${item.revision}"` } : undefined,
      )
      if (!['applied', 'duplicate'].includes(result.outcome))
        throw new ApiError(409, result.code ?? result.outcome)
      p.setSelection({
        kind: 'memory',
        item: { entity_id: id, revision: result.revision ?? 1, payload, score: 0, reasons: [] },
      })
      p.reload()
      close()
    } catch (error) {
      setError(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Layer
      title={item ? t('Edit memory', 'Изменить запись памяти') : t('Create memory', 'Создать запись памяти')}
      close={busy ? () => undefined : close}
    >
      <form className="stack" onSubmit={save}>
        <label>
          {t('Record text', 'Текст записи')}
          <textarea
            value={body}
            required
            maxLength={8192}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <label>
          {t('Category', 'Категория')}
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            {kinds.map((value) => (
              <option key={value} value={value}>
                {label(value, t)}
              </option>
            ))}
          </select>
        </label>
        {!item && (
          <>
            <label>
              {t('Source message ID', 'ID исходного сообщения')}
              <input
                required
                maxLength={128}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
              />
            </label>
            <label>
              {t('Source conversation ID', 'ID исходного диалога')}
              <input
                maxLength={128}
                value={conversation}
                onChange={(event) => setConversation(event.target.value)}
              />
            </label>
          </>
        )}
        <label>
          {t('Reason', 'Причина')}
          <input value={reason} maxLength={1024} onChange={(event) => setReason(event.target.value)} />
        </label>
        <div className="toolbar">
          <label className="check">
            <input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.target.checked)} />
            {t('Pin', 'Закрепить')}
          </label>
          <label className="check">
            <input type="checkbox" checked={locked} onChange={(event) => setLocked(event.target.checked)} />
            {t('Lock', 'Заблокировать')}
          </label>
        </div>
        {error !== undefined && <ErrorState t={t} error={error} />}
        <button className="button primary" disabled={busy}>
          {t('Save record', 'Сохранить запись')}
        </button>
      </form>
    </Layer>
  )
}

function Projects(p: Props) {
  const { t } = p
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  async function create(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await p.call('/v1/projects', 'POST', { id })
      p.reload()
      p.selectScope(`project:${id}`)
      setId('')
    } catch (error) {
      setError(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card title={t('Workspaces', 'Рабочие пространства')}>
      <Result p={p} data={p.projectIds} error={p.projectError}>
        {(ids) => (
          <>
            {['global', ...ids.map((id) => `project:${id}`)].map((scope) => (
              <button className="record" key={scope} onClick={() => p.selectScope(scope)}>
                <Folder size={17} />
                <div>
                  <strong>{scope === 'global' ? t('Global', 'Общая область') : scope.slice(8)}</strong>
                  <small>{scope}</small>
                </div>
                {p.scope === scope && <Check size={16} aria-label={t('Selected', 'Выбрано')} />}
              </button>
            ))}
            {!p.sample && (
              <form className="toolbar filters" onSubmit={create}>
                <label>
                  {t('New project ID', 'ID нового проекта')}
                  <input
                    required
                    pattern="[a-z0-9][a-z0-9_\-]{0,63}"
                    maxLength={64}
                    value={id}
                    onChange={(event) => setId(event.target.value)}
                    placeholder="project-id"
                  />
                </label>
                <button className="button primary" disabled={busy}>
                  <Plus size={16} />
                  {t('Create project', 'Создать проект')}
                </button>
              </form>
            )}
            {error !== undefined && <ErrorState t={t} error={error} />}
          </>
        )}
      </Result>
    </Card>
  )
}

function Devices(p: Props) {
  const { t } = p
  const data = useLoad(key(p), (signal) => read<Device[]>(p, '/v1/devices', signal))
  const [pairing, setPairing] = useState<{ code: string; expires_at: string }>()
  const [revoke, setRevoke] = useState<Device>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [updated, setUpdated] = useState(false)
  const manage = !p.sample && p.view === 'devices'
  async function operate(device?: Device) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    setUpdated(false)
    try {
      if (device) {
        await p.call(`/v1/devices/${encodeURIComponent(device.id)}/revoke`, 'POST', {})
        p.reload()
        setRevoke(undefined)
        setUpdated(true)
      } else setPairing(await p.call('/v1/pairings', 'POST', {}))
    } catch (error) {
      setError(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card
      title={t('Registered devices', 'Зарегистрированные устройства')}
      aside={
        manage && (
          <button className="button primary" disabled={busy} onClick={() => void operate()}>
            <Plus size={16} />
            {t('Pair device', 'Привязать устройство')}
          </button>
        )
      }
    >
      <Result {...data} p={p}>
        {(items) =>
          items.length ? (
            items.map((item) => (
              <article key={item.id} className="record">
                <Monitor size={18} />
                <div>
                  <strong>{item.name}</strong>
                  <small>
                    {t('Last contact', 'Последняя связь')} · {date(item.last_seen, t)} · v{item.version}
                  </small>
                  <small>
                    {item.revoked_at
                      ? `${t('Revoked', 'Отозвано')} · ${date(item.revoked_at, t)}`
                      : t('Authorized · live status unknown', 'Доступ разрешён · текущий статус неизвестен')}
                  </small>
                  {manage && !item.revoked_at && (
                    <DeviceSync id={item.id} call={p.call} t={t} online={p.online} />
                  )}
                </div>
                {manage && !item.revoked_at && (
                  <button className="button" onClick={() => setRevoke(item)}>
                    {t('Revoke access', 'Отозвать доступ')}
                  </button>
                )}
              </article>
            ))
          ) : (
            <Empty title={t('No devices registered', 'Нет зарегистрированных устройств')} />
          )
        }
      </Result>
      {error !== undefined && !revoke && <ErrorState t={t} error={error} />}
      {updated && (
        <div role="status" className="notice">
          {t('Device access revoked.', 'Доступ устройства отозван.')}
        </div>
      )}
      {pairing && (
        <Layer title={t('Pair a device', 'Привязка устройства')} close={() => setPairing(undefined)}>
          <p>
            {t(
              'Enter this single-use code in the Memrova CLI.',
              'Введите этот одноразовый код в Memrova CLI.',
            )}
          </p>
          <pre>
            <code>{pairing.code}</code>
          </pre>
          <p>
            {t('Expires', 'Действует до')} · {date(pairing.expires_at, t)}
          </p>
        </Layer>
      )}
      {revoke && (
        <Layer
          title={t('Revoke device access', 'Отозвать доступ устройства')}
          close={
            busy
              ? () => undefined
              : () => {
                  setError(undefined)
                  setRevoke(undefined)
                }
          }
        >
          <p>
            {revoke.name} ·{' '}
            {t(
              'The device loses server access and its event connection ends.',
              'Устройство потеряет доступ к серверу. Получение событий прекратится.',
            )}
          </p>
          {error !== undefined && <ErrorState t={t} error={error} />}
          <button className="button danger" disabled={busy} onClick={() => void operate(revoke)}>
            {t('Confirm revocation', 'Подтвердить отзыв доступа')}
          </button>
        </Layer>
      )}
    </Card>
  )
}

const exportFormats: Record<ExportFormat, { name: string; mime: string }> = {
  text: { name: 'memrova-context.txt', mime: 'text/plain;charset=utf-8' },
  markdown: { name: 'memrova-context.md', mime: 'text/markdown;charset=utf-8' },
  json: { name: 'memrova-context.json', mime: 'application/json' },
}

function ContextBuilder(p: Props) {
  const { t } = p
  const from = p.selection?.kind === 'context-draft' ? p.selection : undefined
  const [conversation, setConversation] = useState(from?.id ?? '')
  const [conversationCursor, setConversationCursor] = useState('')
  const [messageCursor, setMessageCursor] = useState('')
  const [memory, setMemory] = useState<ExportSelection['memory']>([])
  const [messages, setMessages] = useState<ExportSelection['messages']>(
    from?.message ? [{ conversation_id: from.id, message_id: from.message }] : [],
  )
  const [budget, setBudget] = useState('4000')
  const [format, setFormat] = useState<ExportFormat>('text')
  const [requested, setRequested] = useState<{ value: string; attempt: number }>()
  const [citation, setCitation] = useState<Source>()
  const [action, setAction] = useState<'copy' | 'download'>()
  const [password, setPassword] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState<unknown>()
  const [feedback, setFeedback] = useState('')
  const controller = useRef<AbortController | null>(null)
  const count = memory.length + messages.length
  const input: ExportSelection = {
    stream: p.scope,
    branch: p.branch,
    budget: Number(budget),
    format,
    memory,
    messages,
  }
  const signature = JSON.stringify(input)
  const current = requested?.value === signature ? requested : undefined
  const preview = useLoad(key(p, JSON.stringify(current)), (signal) =>
    current && p.online
      ? p.call<ExportPreview>(
          '/v1/context/export',
          'POST',
          { ...input, action: 'preview' },
          undefined,
          signal,
        )
      : undefined,
  )
  const records = useLoad(key(p), (signal) => loadSearch(p, signal))
  const conversations = useLoad(key(p, conversationCursor), (signal) =>
    read<Page<Conversation>>(
      p,
      url('conversations', {
        stream: p.scope,
        branch: p.branch,
        ...(conversationCursor && { cursor: conversationCursor }),
      }),
      signal,
    ),
  )
  const thread = useLoad(key(p, JSON.stringify([conversation, messageCursor])), async (signal) => {
    if (!conversation) return { items: [], cursor: null } satisfies Page<Message>
    let cursor = messageCursor
    do {
      const page = await read<Page<Message>>(
        p,
        url(`conversations/${encodeURIComponent(conversation)}/messages`, {
          stream: p.scope,
          branch: p.branch,
          ...(cursor && { cursor }),
        }),
        signal,
      )
      if (
        messageCursor ||
        !from?.message ||
        from.id !== conversation ||
        page.items.some((item) => item.id === from.message) ||
        !page.cursor
      )
        return page
      cursor = page.cursor
    } while (cursor)
    return { items: [], cursor: null } satisfies Page<Message>
  })

  useEffect(() => () => controller.current?.abort(), [])

  function prepare() {
    setFeedback('')
    setRequested((previous) => ({ value: signature, attempt: (previous?.attempt ?? 0) + 1 }))
  }
  function close() {
    controller.current?.abort()
    controller.current = null
    setAction(undefined)
    setExportBusy(false)
    setPassword('')
    setExportError(undefined)
  }
  async function exportContext(event: FormEvent) {
    event.preventDefault()
    if (controller.current || !preview.data?.text || !action || !p.online) return
    const request = new AbortController()
    controller.current = request
    setExportBusy(true)
    setExportError(undefined)
    const secret = password
    setPassword('')
    try {
      const packet = await p.call<ExportPreview>(
        '/v1/context/export',
        'POST',
        { ...input, action: 'export', password: secret, preview_id: preview.data.preview_id },
        undefined,
        request.signal,
      )
      if (request.signal.aborted) return
      if (!packet.text) throw new ApiError(409, 'export_changed')
      if (action === 'copy') {
        try {
          await navigator.clipboard.writeText(packet.text)
        } catch {
          throw new ApiError(400, 'clipboard_unavailable')
        }
      } else {
        const { name, mime } = exportFormats[format]
        download(name, packet.text, mime)
      }
      if (!request.signal.aborted) {
        close()
        setFeedback(
          action === 'copy'
            ? t('Context copied.', 'Контекст скопирован.')
            : t('Context download started.', 'Началось скачивание контекста.'),
        )
      }
    } catch (error) {
      if (!request.signal.aborted) setExportError(error)
    } finally {
      if (controller.current === request) {
        controller.current = null
        setExportBusy(false)
      }
    }
  }
  const excerpt = (value: string) => (value.length > 200 ? `${value.slice(0, 199)}…` : value)

  return (
    <Card title={t('Build a context export', 'Собрать контекст для экспорта')}>
      <div className="context-choices">
        <section>
          <h3>{t('Select memory records', 'Выберите записи памяти')}</h3>
          <Result {...records} p={p}>
            {({ memories }) =>
              memories.hits.length ? (
                <div className="choice-list">
                  {memories.hits.map((item) => {
                    const checked = memory.some((selected) => selected.entity_id === item.entity_id)
                    return (
                      <label className="choice" key={item.entity_id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && count >= 20}
                          onChange={(event) =>
                            setMemory(
                              event.target.checked
                                ? [...memory, { entity_id: item.entity_id, revision: item.revision }]
                                : memory.filter((selected) => selected.entity_id !== item.entity_id),
                            )
                          }
                        />
                        <span>
                          {excerpt(item.payload.body)} <code>r{item.revision}</code>
                        </span>
                      </label>
                    )
                  })}
                </div>
              ) : (
                <Empty title={t('No memory available', 'Нет доступной памяти')} />
              )
            }
          </Result>
        </section>
        <section>
          <h3>{t('Select conversation messages', 'Выберите сообщения диалога')}</h3>
          <Result {...conversations} p={p}>
            {(data) => (
              <>
                <label>
                  {t('Conversation', 'Диалог')}
                  <select
                    value={conversation}
                    onChange={(event) => {
                      setConversation(event.target.value)
                      setMessageCursor('')
                    }}
                  >
                    <option value="">{t('Choose a conversation', 'Выберите диалог')}</option>
                    {conversation && !data.items.some((item) => item.conversation_id === conversation) && (
                      <option value={conversation}>{conversation}</option>
                    )}
                    {data.items.map((item) => (
                      <option key={item.conversation_id} value={item.conversation_id}>
                        {item.conversation_id}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="toolbar">
                  {conversationCursor && (
                    <button className="button" onClick={() => setConversationCursor('')}>
                      {t('First conversations', 'Первые диалоги')}
                    </button>
                  )}
                  {data.cursor && (
                    <button className="button" onClick={() => setConversationCursor(data.cursor!)}>
                      {t('Next conversations', 'Следующие диалоги')}
                    </button>
                  )}
                </div>
              </>
            )}
          </Result>
          {conversation && (
            <Result {...thread} p={p}>
              {(data) => (
                <>
                  {data.items.length ? (
                    <div className="choice-list">
                      {data.items.map((item) => {
                        const checked = messages.some((selected) => selected.message_id === item.id)
                        return (
                          <label className="choice" key={item.id}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!checked && count >= 20}
                              onChange={(event) =>
                                setMessages(
                                  event.target.checked
                                    ? [
                                        ...messages,
                                        { conversation_id: item.conversation_id, message_id: item.id },
                                      ]
                                    : messages.filter((selected) => selected.message_id !== item.id),
                                )
                              }
                            />
                            <span>{excerpt(item.redacted_text)}</span>
                          </label>
                        )
                      })}
                    </div>
                  ) : (
                    <Empty title={t('No messages found', 'Сообщения не найдены')} />
                  )}
                  <div className="toolbar">
                    {messageCursor && (
                      <button className="button" onClick={() => setMessageCursor('')}>
                        {t('First messages', 'Первые сообщения')}
                      </button>
                    )}
                    {data.cursor && (
                      <button className="button" onClick={() => setMessageCursor(data.cursor!)}>
                        {t('Next messages', 'Следующие сообщения')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </Result>
          )}
        </section>
      </div>
      <form
        className="toolbar filters"
        onSubmit={(event) => {
          event.preventDefault()
          prepare()
        }}
      >
        <label>
          {t('Export budget', 'Бюджет экспорта')}
          <input
            type="number"
            min="0"
            max="5000"
            required
            value={budget}
            onChange={(event) => setBudget(event.target.value)}
          />
        </label>
        <label>
          {t('Export format', 'Формат экспорта')}
          <select value={format} onChange={(event) => setFormat(event.target.value as ExportFormat)}>
            <option value="text">{t('Plain text', 'Обычный текст')}</option>
            <option value="markdown">Markdown</option>
            <option value="json">JSON</option>
          </select>
        </label>
        <button
          className="button primary"
          disabled={!count || !p.online || Boolean(current && !preview.data && !preview.error)}
        >
          {t('Preview export', 'Предпросмотр экспорта')}
        </button>
      </form>
      <div className="toolbar">
        <div className="meta" role="status">
          {t(`Selected ${count} / 20`, `Выбрано ${count} / 20`)}
        </div>
        {count > 0 && (
          <button
            className="button"
            onClick={() => {
              setMemory([])
              setMessages([])
            }}
          >
            {t('Clear selection', 'Снять выбор')}
          </button>
        )}
      </div>
      {current &&
        p.online &&
        (preview.error ? (
          <ErrorState t={t} error={preview.error} retry={prepare} />
        ) : preview.data ? (
          <section aria-label={t('Export preview', 'Предпросмотр файла')}>
            <h3>{t('Export preview', 'Предпросмотр файла')}</h3>
            <div className="parameter">
              <span>
                {t(
                  'Estimated tokens / budget (UTF-8 upper bound)',
                  'Оценка токенов / бюджет (верхняя граница UTF-8)',
                )}
              </span>
              <code>
                {preview.data.estimated_tokens} / {preview.data.budget}
              </code>
            </div>
            <Evidence p={p} list={preview.data.sources} open={setCitation} />
            {preview.data.text ? (
              <>
                <pre className="context-preview" tabIndex={0}>
                  {preview.data.text}
                </pre>
                {p.sample ? (
                  <p className="meta">
                    {t('Sign in as the owner to export.', 'Для экспорта войдите как владелец.')}
                  </p>
                ) : (
                  <div className="toolbar">
                    <button
                      className="button"
                      onClick={() => {
                        setFeedback('')
                        setAction('download')
                      }}
                    >
                      <ArrowDownToLine size={16} />
                      {t('Download context', 'Скачать контекст')}
                    </button>
                    <button
                      className="button"
                      onClick={() => {
                        setFeedback('')
                        setAction('copy')
                      }}
                    >
                      <Copy size={16} />
                      {t('Copy context', 'Копировать контекст')}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="notice" role="status">
                {t(
                  'This selection exceeds the export budget. Increase it or remove items.',
                  'Выбор превышает бюджет экспорта. Увеличьте бюджет или снимите часть отметок.',
                )}
              </div>
            )}
          </section>
        ) : (
          <Loading t={t} />
        ))}
      {feedback && (
        <div className="notice" role="status">
          {feedback}
        </div>
      )}
      {citation?.conversation_id && (
        <Layer title={t('Source message', 'Исходное сообщение')} close={() => setCitation(undefined)}>
          <Thread
            p={p}
            embedded
            chosen={{ kind: 'source', id: citation.conversation_id, message: citation.message_id }}
          />
        </Layer>
      )}
      {action && (
        <Layer title={t('Confirm context export', 'Подтвердите экспорт контекста')} close={close}>
          <form onSubmit={(event) => void exportContext(event)}>
            <p className="meta">
              {t('Selected workspace', 'Выбранная область')}{' '}
              <code>{p.scope === 'global' ? t('Global', 'Общая область') : p.scope.slice(8)}</code>
            </p>
            <label>
              {t('Owner password', 'Пароль владельца')}
              <input
                data-dialog-focus
                autoComplete="current-password"
                type="password"
                maxLength={512}
                readOnly={exportBusy}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <div className="toolbar">
              <button className="button primary" disabled={!p.online || !password || exportBusy}>
                {t('Confirm export', 'Подтвердить экспорт')}
              </button>
            </div>
            {exportBusy && <Loading t={t} />}
            {exportError !== undefined && <ErrorState t={t} error={exportError} />}
          </form>
        </Layer>
      )}
    </Card>
  )
}

function Inspector(p: Props) {
  const { t } = p
  const [budget, setBudget] = useState('4000')
  const [id, setId] = useState('')
  const [packet, setPacket] = useState<Packet>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  async function load(event: FormEvent, inspect: boolean) {
    event.preventDefault()
    if (pending.current) return
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setError(undefined)
    setPacket(undefined)
    try {
      const next = inspect
        ? await read<Packet>(
            p,
            url(`context/${encodeURIComponent(id.trim())}`, { stream: p.scope }),
            request.signal,
          )
        : await p.call<Packet>(
            '/v1/context',
            'POST',
            {
              stream: p.scope,
              branch: p.branch,
              budget: Number(budget),
            },
            undefined,
            request.signal,
          )
      if (request.signal.aborted) return
      setPacket(next)
      setId(next.context_id)
      p.setSelection({ kind: 'context', id: next.context_id })
    } catch (error) {
      if (!request.signal.aborted) setError(error)
    } finally {
      if (!request.signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  const warnings: Record<string, string> = {
    ambiguous_task: t('Several active tasks match this scope.', 'В этой области несколько активных задач.'),
    dirty_files_require_review: t(
      'Review the reported local files before editing.',
      'Перед правками проверьте указанные локальные файлы.',
    ),
    head_unconfirmed: t('The reported commit remains unconfirmed.', 'Указанный коммит пока не подтверждён.'),
    insufficient_budget: t(
      'No content fits the available budget.',
      'Доступного бюджета не хватило для содержимого.',
    ),
  }
  const includedSources = new Map<string, Source[]>()
  for (const line of packet?.text?.split('\n') ?? []) {
    if (!line.startsWith('{')) continue
    try {
      const { details, sources, source } = JSON.parse(line) as {
        details?: string
        sources?: string[]
        source?: string
      }
      if (details)
        includedSources.set(
          details,
          (sources ?? (source ? [source] : [])).map((id) => ({ message_id: id })),
        )
    } catch {
      // The quoted packet is still readable when older servers omit a structured block.
    }
  }
  return (
    <div className="stack">
      <Card title={t('Context packet', 'Пакет контекста')}>
        <form className="toolbar filters" onSubmit={(event) => void load(event, false)}>
          <label>
            {t('Context budget', 'Бюджет контекста')}
            <input
              type="number"
              min="0"
              max="100000"
              required
              value={budget}
              onChange={(event) => setBudget(event.target.value)}
            />
          </label>
          <button className="button primary" disabled={busy || !p.online}>
            {t('Prepare context', 'Подготовить контекст')}
          </button>
        </form>
        <form className="toolbar filters" onSubmit={(event) => void load(event, true)}>
          <label>
            {t('Context ID', 'ID контекста')}
            <input value={id} required maxLength={128} onChange={(event) => setId(event.target.value)} />
          </label>
          <button className="button" disabled={busy || !p.online}>
            {t('Inspect saved context', 'Проверить сохранённый контекст')}
          </button>
        </form>
        {busy && <Loading t={t} />}
        {error !== undefined && <ErrorState t={t} error={error} />}
      </Card>
      {packet && (
        <Card
          title={t('Delivery and limits', 'Доставка и ограничения')}
          aside={<span className="badge">{label(packet.delivery, t)}</span>}
        >
          <div className="parameter">
            <span>{t('Estimated tokens / budget', 'Оценка токенов / бюджет')}</span>
            <code>
              {packet.estimated_tokens} / {packet.budget}
            </code>
          </div>
          <div className="parameter">
            <span>{t('Counting method', 'Метод подсчёта')}</span>
            <span>
              {packet.counter === 'utf8-byte-upper-bound'
                ? t('UTF-8 byte upper bound', 'Верхняя граница по байтам UTF-8')
                : packet.counter}
            </span>
          </div>
          <div className="parameter">
            <span>{t('Task state', 'Состояние задачи')}</span>
            <span>
              {packet.state === 'choose'
                ? t('Task selection required', 'Нужно выбрать задачу')
                : packet.state === 'resume'
                  ? t('Active task', 'Активная задача')
                  : packet.state === 'no-task'
                    ? t('No active task', 'Нет активной задачи')
                    : packet.state}
            </span>
          </div>
          {packet.warnings.length > 0 && (
            <ul className="notice">
              {packet.warnings.map((value) => (
                <li key={value}>{warnings[value] ?? value}</li>
              ))}
            </ul>
          )}
          {[
            { name: t('Included', 'Включено'), values: packet.included },
            { name: t('Skipped', 'Пропущено'), values: packet.skipped },
          ].map((group) => (
            <section key={group.name}>
              <h3>
                {group.name} ({group.values.length})
              </h3>
              {group.values.map((item) => {
                const evidence = includedSources.get(item.entity_id)
                return (
                  <div key={`${item.entity_id}:${item.revision}`}>
                    <div className="parameter">
                      <code>
                        {short(item.entity_id)} · r{item.revision}
                      </code>
                      <span>
                        {item.reason
                          .split(', ')
                          .map((reason) => rankingReason(reason, t))
                          .join(' · ')}
                      </span>
                    </div>
                    {evidence?.length ? <Evidence p={p} list={evidence} /> : null}
                  </div>
                )
              })}
            </section>
          ))}
          {packet.text && (
            <pre className="context-preview" tabIndex={0}>
              {packet.text}
            </pre>
          )}
        </Card>
      )}
      <ContextBuilder {...p} />
    </div>
  )
}

function Diagnostics(p: Props) {
  const { t } = p
  const data = useLoad(key(p), (signal) => read<Capabilities>(p, '/v1/capabilities', signal))
  return (
    <Card
      title={t('Server capabilities', 'Возможности сервера')}
      aside={
        <button className="button" onClick={p.reload}>
          {t('Refresh', 'Обновить')}
        </button>
      }
    >
      <Result {...data} p={p}>
        {(value) => (
          <>
            <div className="parameter">
              <span>{t('Protocol', 'Протокол')}</span>
              <code>{value.protocol}</code>
            </div>
            <div className="parameter">
              <span>FTS5</span>
              <strong>{value.fts5 ? t('Available', 'Доступен') : t('Unavailable', 'Недоступен')}</strong>
            </div>
            <div className="parameter">
              <span>sqlite-vec</span>
              <code>{value.vectorVersion ?? t('Unavailable', 'Недоступен')}</code>
            </div>
            <div className="evidence">
              {value.features.map((feature) => (
                <span className="badge" key={feature}>
                  <CircleDot size={13} />
                  {feature}
                </span>
              ))}
            </div>
          </>
        )}
      </Result>
    </Card>
  )
}

function AnalyticsView(p: Props) {
  const { t } = p
  const data = useLoad(JSON.stringify([p.scope, p.refresh]), (signal) =>
    read<Analytics>(p, url('analytics', { stream: p.scope, source_branches: '1' }), signal),
  )
  const number = new Intl.NumberFormat(t('en', 'ru'))
  const day = new Intl.DateTimeFormat(t('en', 'ru'), { dateStyle: 'medium', timeZone: 'UTC' })
  const noData = t('No data', 'Нет данных')
  const row = (name: string, value: number | null) => (
    <div className="parameter" key={name}>
      <span>{name}</span>
      <strong>{value === null ? noData : number.format(value)}</strong>
    </div>
  )
  const breakdown = (title: string, groups: Analytics['sources']) => (
    <Card title={title}>
      {groups.length ? (
        <>
          <p>
            {t(
              'Up to 12 groups by message count, including missing metadata.',
              'До 12 групп по числу сообщений с учётом отсутствующих метаданных.',
            )}
          </p>
          {groups.map((item) => (
            <div className="parameter" key={JSON.stringify(item.name)}>
              <span>{item.name ?? t('Unknown', 'Неизвестно')}</span>
              <strong>{number.format(item.messages)}</strong>
            </div>
          ))}
        </>
      ) : (
        <Empty title={t('No recorded messages', 'Нет сохранённых сообщений')} />
      )}
    </Card>
  )
  return (
    <div className="stack">
      <Result {...data} p={p}>
        {(value) => (
          <>
            <Card
              title={t('Stored history', 'Сохранённая история')}
              aside={
                <button className="button" onClick={p.reload}>
                  {t('Refresh', 'Обновить')}
                </button>
              }
            >
              {row(t('Conversations', 'Диалоги'), value.totals.conversations)}
              {row(t('Messages', 'Сообщения'), value.totals.messages)}
              {row(t('Tool calls', 'Вызовы инструментов'), value.totals.tool_calls)}
              {row(t('Tool results', 'Результаты инструментов'), value.totals.tool_results)}
              {row(t('Messages without dates', 'Сообщения без даты'), value.totals.undated_messages)}
            </Card>
            {breakdown(t('Messages by harness', 'Сообщения по средам запуска'), value.sources)}
            {breakdown(t('Messages by model', 'Сообщения по моделям'), value.models)}
            <Card title={t('Daily activity (UTC)', 'Активность по дням (UTC)')}>
              {value.activity.length ? (
                <>
                  <p>
                    {t(
                      'Latest 30 days with dated messages.',
                      'До 30 последних дней с датированными сообщениями.',
                    )}
                  </p>
                  {value.activity.map((item) => (
                    <div className="record" key={item.day}>
                      <div>
                        <strong>
                          <time dateTime={item.day}>{day.format(new Date(item.day))}</time>
                        </strong>
                        <small>
                          {t('Messages', 'Сообщения')} · {number.format(item.messages)}
                        </small>
                      </div>
                      <Evidence p={p} list={[item]} open={(entry) => source(p, entry, item.branch)} />
                    </div>
                  ))}
                </>
              ) : (
                <Empty title={t('No dated activity', 'Нет датированной активности')} />
              )}
            </Card>
            <Card
              title={t('Context delivery', 'Доставка контекста')}
              aside={
                <button className="button" onClick={() => p.navigate('inspector')}>
                  {t('Open inspector', 'Открыть инспектор')} <ArrowRight size={14} />
                </button>
              }
            >
              {row(t('Prepared', 'Подготовлено'), value.context.prepared)}
              {row(t('Sent', 'Отправлено'), value.context.sent)}
              {row(t('Acknowledged', 'Подтверждено'), value.context.acknowledged)}
              {row(
                t(
                  'Estimated context tokens (UTF-8 upper bound)',
                  'Оценка токенов контекста (верхняя граница по UTF-8)',
                ),
                value.context.estimated_tokens,
              )}
            </Card>
            <Card title={t('Usage', 'Расход')}>
              {row(t('Provider token usage', 'Расход токенов поставщика'), value.usage.provider_tokens)}
              {row(t('Cost', 'Стоимость'), value.usage.cost)}
            </Card>
            <Card title={t('Database size over time', 'Размер базы данных по дням')}>
              <StorageChart t={t} points={value.usage.storage_history} />
            </Card>
          </>
        )}
      </Result>
    </div>
  )
}

function Appearance({ t, settings, setSettings, appearanceSync }: Props) {
  return (
    <div className="stack">
      <Card title={t('Appearance', 'Внешний вид')}>
        <div className="settings-grid">
          <label>
            {t('Language', 'Язык')}
            <select
              aria-label={t('Language', 'Язык')}
              value={settings.language}
              onChange={(event) =>
                setSettings({ ...settings, language: event.target.value as SettingsValue['language'] })
              }
            >
              <option value="en">English</option>
              <option value="ru">Русский</option>
            </select>
          </label>
          <label>
            {t('Theme', 'Тема')}
            <select
              aria-label={t('Theme', 'Тема')}
              value={settings.customTheme ? 'custom' : settings.theme}
              onChange={(event) => {
                const theme = event.target.value
                if (theme === 'dark' || theme === 'light' || theme === 'system')
                  setSettings({ ...settings, theme, customTheme: undefined })
              }}
            >
              <option value="dark">{t('Dark', 'Тёмная')}</option>
              <option value="light">{t('Light', 'Светлая')}</option>
              <option value="system">{t('System', 'Системная')}</option>
              {settings.customTheme && <option value="custom">{t('Custom', 'Пользовательская')}</option>}
            </select>
          </label>
          <label>
            {t('Accent', 'Акцент')}
            <select
              aria-label={t('Accent', 'Акцент')}
              value={settings.customTheme ? 'custom' : settings.accent}
              disabled={Boolean(settings.customTheme)}
              onChange={(event) =>
                setSettings({ ...settings, accent: event.target.value as SettingsValue['accent'] })
              }
            >
              <option value="violet">{t('Violet', 'Фиолетовый')}</option>
              <option value="mint">{t('Mint', 'Мятный')}</option>
              <option value="blue">{t('Blue', 'Синий')}</option>
              <option value="amber">{t('Amber', 'Янтарный')}</option>
              {settings.customTheme && (
                <option value="custom">{t('From custom theme', 'Из пользовательской темы')}</option>
              )}
            </select>
          </label>
          <label>
            {t('Density', 'Плотность')}
            <select
              aria-label={t('Density', 'Плотность')}
              value={settings.density}
              onChange={(event) =>
                setSettings({ ...settings, density: event.target.value as SettingsValue['density'] })
              }
            >
              <option value="comfortable">{t('Comfortable', 'Обычная')}</option>
              <option value="compact">{t('Compact', 'Компактная')}</option>
            </select>
          </label>
          <label>
            {t('Interface font', 'Шрифт интерфейса')}
            <select
              aria-label={t('Interface font', 'Шрифт интерфейса')}
              value={settings.font}
              onChange={(event) =>
                setSettings({ ...settings, font: event.target.value as SettingsValue['font'] })
              }
            >
              <option value="inter">Inter</option>
              <option value="system">{t('System', 'Системный')}</option>
              <option value="mono">{t('Monospace', 'Моноширинный')}</option>
            </select>
          </label>
          <label>
            {t('Text size', 'Размер текста')}
            <select
              aria-label={t('Text size', 'Размер текста')}
              value={settings.scale}
              onChange={(event) =>
                setSettings({ ...settings, scale: Number(event.target.value) as SettingsValue['scale'] })
              }
            >
              {[90, 100, 110, 125].map((value) => (
                <option key={value} value={value}>
                  {value}%
                </option>
              ))}
            </select>
          </label>
        </div>
        <AppearanceStatus sync={appearanceSync} t={t} />
        <button className="button" onClick={() => setSettings({ ...defaults, language: settings.language })}>
          {t('Reset appearance', 'Сбросить внешний вид')}
        </button>
      </Card>
      <CustomTheme
        t={t}
        active={settings.customTheme}
        apply={(customTheme) => setSettings({ ...settings, customTheme })}
        reset={() => setSettings({ ...settings, customTheme: undefined })}
      />
    </div>
  )
}

type BackupStatus = {
  state: 'disabled' | 'idle' | 'running' | 'verified' | 'failed'
  kind: 'daily' | 'manual' | null
  started_at: string | null
  finished_at: string | null
  latest: { archive: string; captured_at: string; databases: number; created: boolean } | null
}

function Backups({ t, call, online, sample, refresh }: Props) {
  const [status, setStatus] = useState<BackupStatus>()
  const [error, setError] = useState<unknown>()
  const [startError, setStartError] = useState<unknown>()
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const refreshStatus = () => {
    setStartError(undefined)
    setAttempt((value) => value + 1)
  }
  useEffect(() => {
    if (!online || busy) return
    const controller = new AbortController()
    let timer: number | undefined
    async function readStatus() {
      try {
        const result = await call<BackupStatus>('/v1/backups', 'GET', undefined, undefined, controller.signal)
        if (controller.signal.aborted) return
        setStatus(result)
        setError(undefined)
        if (result.state === 'running') timer = window.setTimeout(readStatus, 1000)
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason)
      }
    }
    void readStatus()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [online, busy, attempt, refresh, call])
  async function create() {
    if (!online || busy || sample || !status || status.state === 'running' || status.state === 'disabled')
      return
    setBusy(true)
    setStartError(undefined)
    try {
      setStatus(await call<BackupStatus>('/v1/backups', 'POST'))
    } catch (reason) {
      setStartError(reason)
    } finally {
      setBusy(false)
    }
  }
  const state = {
    disabled: t('Online backups are off', 'Онлайн-копии отключены'),
    idle: t('Waiting for the first backup', 'Ожидание первой копии'),
    running: t('Backup in progress', 'Создаётся копия'),
    verified: t('Archive verified', 'Архив проверен'),
    failed: t('Backup failed', 'Ошибка резервного копирования'),
  }
  return (
    <div className="stack">
      <Card
        title={t('Server backups', 'Копии сервера')}
        aside={
          <button className="button" disabled={busy || !online} onClick={refreshStatus}>
            {t('Refresh status', 'Обновить статус')}
          </button>
        }
      >
        {(error !== undefined || startError !== undefined) && (
          <ErrorState t={t} error={error ?? startError} retry={refreshStatus} />
        )}
        {!status && online && !error && <Loading t={t} />}
        {status && (
          <>
            <article className="record" role="status">
              <Database size={18} />
              <div>
                <strong>{state[status.state]}</strong>
                {status.kind && (
                  <small>
                    {status.kind === 'daily' ? t('Daily', 'Ежедневная') : t('Manual', 'Ручная')} ·{' '}
                    {date(status.finished_at ?? status.started_at, t)}
                  </small>
                )}
              </div>
            </article>
            {status.state === 'disabled' ? (
              <div className="notice">
                {sample
                  ? t('The demo cannot run backup jobs.', 'В демо создание копий недоступно.')
                  : t(
                      'Start the server with --backup-dir, --journal and --key-file to enable backups.',
                      'Для включения запустите сервер с --backup-dir, --journal и --key-file.',
                    )}
              </div>
            ) : (
              <>
                {status.state === 'failed' && (
                  <div role="alert" className="notice">
                    {t(
                      'Check disk space, directory permissions and the deletion journal on the server.',
                      'Проверьте место на диске, права на каталог и журнал удалений на сервере.',
                    )}
                  </div>
                )}
                <div className="notice">
                  {t(
                    'Includes all projects and global data. Manual archives stay on the server until an operator removes them.',
                    'Копия включает все проекты и глобальные данные. Ручные архивы хранятся на сервере, пока оператор их не удалит.',
                  )}
                </div>
                <div className="record">
                  <button
                    className="button primary"
                    disabled={!online || busy || status.state === 'running' || sample || !!error}
                    onClick={() => void create()}
                  >
                    {t('Create encrypted backup', 'Создать зашифрованную копию')}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </Card>
      {status?.latest && (
        <Card title={t('Last verified archive', 'Последний проверенный архив')}>
          <article className="record">
            <Database size={18} />
            <div>
              <strong style={{ overflowWrap: 'anywhere' }}>{status.latest.archive}</strong>
              <small>
                {date(status.latest.captured_at, t)} · {t('Databases', 'Базы данных')} ·{' '}
                {status.latest.databases}
              </small>
            </div>
          </article>
          <div className="notice">
            {t(
              'Daily retention keeps 7 days, 4 weeks and 6 months. Restore into an empty directory with the recovery key and the latest deletion journal. Restored devices require pairing again.',
              'Ротация сохраняет 7 дневных, 4 недельных и 6 месячных копий. Для восстановления в пустой каталог нужны ключ и свежий журнал удалений. Устройства потребуется привязать заново.',
            )}
          </div>
        </Card>
      )}
    </div>
  )
}
