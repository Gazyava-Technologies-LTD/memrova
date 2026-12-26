import { useState } from 'react'
import { MessageSquare } from 'lucide-react'
import { ApiError, useLoad, type Page, type Requester, type Source, type Version } from './api'
import { Empty, ErrorState, type Translate } from './main'
import { wordDiff, type DiffPart } from './word-diff'

type Props = {
  t: Translate
  label: (value: string) => string
  call: Requester
  stream: string
  branch: string
  entity: string
  refresh: number
  visible: boolean | undefined
  reload: () => void
  open: (item: Required<Source>) => void
}

function visible(version: Version, branch: string) {
  const { branch: ownerBranch, worktree, device, expires_at } = version.payload
  return (
    (!ownerBranch || ownerBranch === branch) &&
    !worktree &&
    (!device || device === 'owner') &&
    (!expires_at || Date.parse(expires_at) > Date.now())
  )
}

function citations(version: Version): Source[] {
  const { evidence, verification, edges } = version.payload
  return [
    ...(verification ? [{ message_id: verification.evidence }] : []),
    ...(edges?.map((edge) => ({ message_id: edge.evidence })) ?? []),
    ...evidence,
  ]
}

function asOf(versions: Version[], day: string) {
  const end = Date.parse(day + 'T23:59:59.999Z')
  let latest: Version | undefined
  for (const version of versions) {
    if (!version.conflict_id && Date.parse(version.created_at) <= end) latest = version
  }
  return latest
}

async function loadHistory(p: Props, signal: AbortSignal) {
  const versions: Version[] = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    if (cursor && cursors.has(cursor)) throw new ApiError(400, 'invalid_cursor')
    if (cursor) cursors.add(cursor)
    const query = new URLSearchParams({ stream: p.stream, limit: '100', ...(cursor && { cursor }) })
    const page: Page<Version> = await p.call(
      `/v1/memories/${encodeURIComponent(p.entity)}/versions?${query}`,
      'GET',
      undefined,
      undefined,
      signal,
    )
    versions.push(...page.items)
    cursor = page.cursor
  } while (cursor)
  return versions
}

export function RevisionComparison(p: Props) {
  const { t } = p
  const [mode, setMode] = useState<'revision' | 'date'>('revision')
  const [baseRevision, setBaseRevision] = useState<string>()
  const [compareRevision, setCompareRevision] = useState<string>()
  const [baseDate, setBaseDate] = useState('')
  const [compareDate, setCompareDate] = useState('')
  const scope = [p.stream, p.branch, p.entity, p.refresh, p.visible]
  const history = useLoad(JSON.stringify(scope), (signal) => (p.visible ? loadHistory(p, signal) : undefined))
  const versions = history.data?.filter((version) => visible(version, p.branch)) ?? []
  const accepted = versions.filter((version) => !version.conflict_id)
  const base = baseRevision ?? String(accepted.at(-2)?.revision ?? '')
  const compare = compareRevision ?? String(accepted.at(-1)?.revision ?? '')
  function choose(revision: string, date: string) {
    if (mode === 'revision') return versions.find((version) => String(version.revision) === revision)
    const version = asOf(history.data ?? [], date)
    return version && visible(version, p.branch) ? version : undefined
  }
  const left = choose(base, baseDate)
  const right = choose(compare, compareDate)
  const ids = [
    ...new Set(
      [left, right].flatMap((version) => (version ? citations(version).map((item) => item.message_id) : [])),
    ),
  ]
  const proofs = useLoad(JSON.stringify([...scope, left?.revision, right?.revision, ids]), (signal) =>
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
  const resolved = new Map(proofs.data?.items.map((item) => [item.message_id, item]))
  function available(version: Version) {
    return citations(version).every(({ message_id, conversation_id }) => {
      const item = resolved.get(message_id)
      return item && (!conversation_id || item.conversation_id === conversation_id)
    })
  }
  const earlier = left && available(left) ? left : undefined
  const later = right && available(right) ? right : undefined
  const diff = earlier && later ? wordDiff(earlier.payload.body, later.payload.body) : []
  const metadataChanges: string[] = []
  if (earlier && later) {
    const before = earlier.payload
    const after = later.payload
    if (before.kind !== after.kind) metadataChanges.push(t('Category', 'Категория'))
    if (before.status !== after.status) metadataChanges.push(t('Status', 'Статус'))
    if (before.reason !== after.reason) metadataChanges.push(t('Reason', 'Причина'))
    if (before.lifecycle !== after.lifecycle) metadataChanges.push(t('Task state', 'Состояние задачи'))
    if (Boolean(before.pinned) !== Boolean(after.pinned)) metadataChanges.push(t('Pin', 'Закрепление'))
    if (Boolean(before.locked) !== Boolean(after.locked)) metadataChanges.push(t('Lock', 'Блокировка'))
    const sourceIds = (version: Version) =>
      [...new Set(citations(version).map((item) => item.message_id))].sort().join(',')
    if (sourceIds(earlier) !== sourceIds(later)) metadataChanges.push(t('Sources', 'Источники'))
  }
  const timestamp = new Intl.DateTimeFormat(t('en', 'ru'), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  })
  const status = (version: Version) =>
    version.conflict_id
      ? t('Conflict variant', 'Конфликтная версия')
      : version.resolved_id
        ? t('Conflict resolution', 'Разрешение конфликта')
        : ''
  const loading = (
    <div className="notice" role="status">
      {t('Loading…', 'Загрузка…')}
    </div>
  )

  function panel(title: string, version: Version | undefined, date: string, parts: DiffPart[]) {
    const unavailable = version && !available(version)
    return (
      <section className="revision-side" aria-label={title}>
        <h3>{title}</h3>
        {!version ? (
          <p className="meta">
            {mode === 'date' && date
              ? t(
                  'No accepted revision in this branch by this date.',
                  'В этой ветке нет принятой версии на выбранную дату.',
                )
              : mode === 'date'
                ? t('Choose a date.', 'Выберите дату.')
                : t('Choose a revision.', 'Выберите версию.')}
          </p>
        ) : (
          <>
            <div className="revision-meta">
              <strong>r{version.revision}</strong>
              <time dateTime={version.created_at}>{timestamp.format(new Date(version.created_at))} UTC</time>
              {status(version) && <span className="badge">{status(version)}</span>}
            </div>
            {unavailable ? (
              <p className="notice">
                {t(
                  'Sources for this revision are unavailable in this branch.',
                  'Источники этой версии недоступны в выбранной ветке.',
                )}
              </p>
            ) : (
              <>
                <p className="meta">
                  {t('Author', 'Автор')} {p.label(version.author)} · {p.label(version.payload.kind)} ·{' '}
                  {p.label(version.payload.status)}
                  {version.payload.pinned && ` · ${t('Pinned', 'Закреплено')}`}
                  {version.payload.locked && ` · ${t('Locked', 'Заблокировано')}`}
                  {version.payload.lifecycle && ` · ${p.label(version.payload.lifecycle)}`}
                </p>
                <p className="revision-text">
                  {parts.length
                    ? parts.map(({ change, text }, index) => {
                        if (change === 'same') return <span key={index}>{text}</span>
                        const Mark = change === 'removed' ? 'del' : 'ins'
                        return (
                          <Mark key={index}>
                            <span className="sr-only">
                              {change === 'removed' ? t('Removed ', 'Удалено ') : t('Added ', 'Добавлено ')}
                            </span>
                            {text}
                          </Mark>
                        )
                      })
                    : version.payload.body}
                </p>
                {version.payload.reason && <p className="meta">{version.payload.reason}</p>}
                <div className="evidence">
                  {[...new Set(citations(version).map((item) => item.message_id))].map((id) => {
                    const item = resolved.get(id)
                    return (
                      item && (
                        <button
                          key={id}
                          className="button"
                          onClick={() => p.open(item)}
                          aria-label={`${t('Open source', 'Открыть источник')} ${id}`}
                        >
                          <MessageSquare size={14} /> {t('Open source', 'Открыть источник')}{' '}
                          <code>{id.length > 23 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id}</code>
                        </button>
                      )
                    )
                  })}
                </div>
              </>
            )}
          </>
        )}
      </section>
    )
  }
  if (p.visible === false)
    return (
      <Empty
        title={t('This record is unavailable in the selected scope', 'Запись недоступна в выбранной области')}
      />
    )
  if (history.error !== undefined) return <ErrorState t={t} error={history.error} retry={p.reload} />
  if (history.data === undefined) return loading
  if (!versions.length)
    return <Empty title={t('No revisions in this branch', 'В этой ветке нет доступных версий')} />
  const options = versions.map((version) => (
    <option value={version.revision} key={version.revision}>
      r{version.revision} · {timestamp.format(new Date(version.created_at))}
      {status(version) && ` · ${status(version)}`}
    </option>
  ))
  return (
    <section className="revision-comparison" aria-label={t('Revision comparison', 'Сравнение версий')}>
      <div className="toolbar filters">
        <label>
          {t('Compare by', 'Сравнить по')}
          <select
            aria-label={t('Compare by', 'Сравнить по')}
            value={mode}
            onChange={(event) => setMode(event.target.value as 'revision' | 'date')}
          >
            <option value="revision">{t('Revision', 'Версии')}</option>
            <option value="date">{t('Date (UTC)', 'Дате (UTC)')}</option>
          </select>
        </label>
        {mode === 'revision' ? (
          <>
            <label>
              {t('Base revision', 'Базовая версия')}
              <select
                aria-label={t('Base revision', 'Базовая версия')}
                value={base}
                onChange={(event) => setBaseRevision(event.target.value)}
              >
                <option value="">{t('Choose a revision', 'Выберите версию')}</option>
                {options}
              </select>
            </label>
            <label>
              {t('Comparison revision', 'Версия для сравнения')}
              <select
                aria-label={t('Comparison revision', 'Версия для сравнения')}
                value={compare}
                onChange={(event) => setCompareRevision(event.target.value)}
              >
                <option value="">{t('Choose a revision', 'Выберите версию')}</option>
                {options}
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              {t('Base date (UTC)', 'Базовая дата (UTC)')}
              <input type="date" value={baseDate} onChange={(event) => setBaseDate(event.target.value)} />
            </label>
            <label>
              {t('Comparison date (UTC)', 'Дата для сравнения (UTC)')}
              <input
                type="date"
                value={compareDate}
                onChange={(event) => setCompareDate(event.target.value)}
              />
            </label>
          </>
        )}
      </div>
      {proofs.error !== undefined ? (
        <ErrorState t={t} error={proofs.error} retry={p.reload} />
      ) : ids.length && proofs.data === undefined ? (
        loading
      ) : (
        <>
          {earlier && later && (
            <div className="revision-key meta" role="status">
              {earlier.payload.body === later.payload.body ? (
                t('Text unchanged', 'Текст без изменений')
              ) : (
                <>
                  <span className="removed">{t('Removed text', 'Удалённый текст')}</span>
                  <span className="added">{t('Added text', 'Добавленный текст')}</span>
                </>
              )}
              {metadataChanges.length > 0 && (
                <span>
                  {t('Changed fields', 'Изменились поля')} · {metadataChanges.join(' · ')}
                </span>
              )}
            </div>
          )}
          <div className="revision-grid">
            {panel(
              t('Base snapshot', 'Базовый снимок'),
              left,
              baseDate,
              diff.filter((part) => part.change !== 'added'),
            )}
            {panel(
              t('Comparison snapshot', 'Снимок для сравнения'),
              right,
              compareDate,
              diff.filter((part) => part.change !== 'removed'),
            )}
          </div>
        </>
      )}
    </section>
  )
}
