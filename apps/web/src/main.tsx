import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  Archive,
  BrainCircuit,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Command,
  Database,
  Folder,
  GitBranch,
  Globe2,
  History,
  HardDrive,
  LayoutGrid,
  LogOut,
  Menu,
  MessageSquare,
  Monitor,
  Network,
  PanelRight,
  Search as SearchIcon,
  Settings,
  Shield,
  X,
} from 'lucide-react'
import { ApiError, request, useLoad, type Requester } from './api'
import { demo } from './demo'
import { themeAppearance } from './theme'
import { useAppearance } from './appearance'
export type { Appearance as SettingsValue } from '../../../packages/core/appearance'
import { Workbench, type Selection, type View } from './views'
import './style.css'

const views = [
  ['overview', 'Overview', 'Обзор', LayoutGrid],
  ['search', 'Search', 'Поиск', SearchIcon],
  ['conversations', 'Conversations', 'Диалоги', MessageSquare],
  ['memory', 'Memory', 'Память', BrainCircuit],
  ['graph', 'Knowledge graph', 'Граф знаний', Network],
  ['timeline', 'Timeline', 'Хронология', History],
  ['projects', 'Projects', 'Проекты', Folder],
  ['devices', 'Devices', 'Устройства', Monitor],
  ['activity', 'Activity', 'Активность', Activity],
  ['inspector', 'Context inspector', 'Инспектор контекста', PanelRight],
  ['analytics', 'Analytics', 'Аналитика', ChartNoAxesColumn],
  ['integrations', 'Integrations', 'Интеграции', Archive],
  ['backups', 'Backups', 'Резервные копии', HardDrive],
  ['diagnostics', 'Diagnostics', 'Диагностика', Shield],
  ['settings', 'Settings', 'Настройки', Settings],
] as const
export type Translate = (en: string, ru: string) => string

export function ErrorState({ error, t, retry }: { error: unknown; t: Translate; retry?: () => void }) {
  const code = error instanceof ApiError ? error.code : 'network'
  const known: Record<string, string> = {
    unauthorized: t('Access expired or the password is incorrect.', 'Доступ истёк или пароль неверен.'),
    session_unavailable: t(
      'The browser could not establish a secure session. Allow cookies and open the panel over trusted HTTPS.',
      'Браузер не смог открыть защищённую сессию. Разрешите файлы cookie и откройте панель по HTTPS с доверенным сертификатом.',
    ),
    web_entry_rejected: t(
      'This sign-in attempt was declined. Open a fresh panel link from Telegram.',
      'Вход не выполнен. Откройте новую ссылку на панель из Telegram.',
    ),
    owner_required: t('This action requires owner access.', 'Требуется доступ владельца.'),
    demo_readonly: t('The demo is read-only.', 'Демо доступно только для чтения.'),
    backup_rate_limited: t(
      'Wait a minute between manual backups.',
      'Между ручными копиями должна пройти минута.',
    ),
    rate_limited: t(
      'Too many requests. Try again in a minute.',
      'Слишком много запросов. Повторите через минуту.',
    ),
    network: t('Unable to reach the server.', 'Не удалось связаться с сервером.'),
    invalid_request: t('The server rejected these values.', 'Сервер отклонил введённые значения.'),
    unknown_context: t(
      'No saved report has this context ID in the selected workspace.',
      'В выбранной области нет отчёта с таким ID контекста.',
    ),
    export_unavailable: t(
      'A selected item or source is unavailable. Refresh the selection and preview again.',
      'Выбранный элемент или источник недоступен. Обновите выбор и повторите предпросмотр.',
    ),
    export_changed: t(
      'The source content changed. Prepare a new preview before exporting.',
      'Содержимое источника изменилось. Подготовьте новый предпросмотр.',
    ),
    export_over_budget: t('The selection exceeds the export budget.', 'Выбор превышает бюджет экспорта.'),
    invalid_export_password: t('The owner password is incorrect.', 'Неверный пароль владельца.'),
    clipboard_unavailable: t(
      'The clipboard is unavailable. You can download the context instead.',
      'Буфер обмена недоступен. Контекст можно скачать.',
    ),
  }
  return (
    <div role="alert" className="notice error">
      <span>
        {known[code] ?? t('The request could not be completed.', 'Не удалось выполнить запрос.')}{' '}
        <small>{!known[code] && code}</small>
      </span>
      {retry && (
        <button className="button" onClick={retry}>
          {t('Retry', 'Повторить')}
        </button>
      )}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Database size={25} aria-hidden="true" />
      <strong>{title}</strong>
      {children && <div>{children}</div>}
    </div>
  )
}

export function Layer({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    const previous = document.activeElement as HTMLElement | null
    dialog?.showModal()
    dialog?.querySelector<HTMLElement>('[data-dialog-focus]')?.focus()
    return () => {
      dialog?.close()
      previous?.focus()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <div className="dialog-title">
        <h2>{title}</h2>
        <button
          className="icon"
          aria-label={document.documentElement.lang === 'ru' ? 'Закрыть' : 'Close'}
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  )
}

const standaloneDemo = import.meta.env.MODE === 'demo'

function App() {
  const [token, setToken] = useState('')
  const [sample, setSample] = useState(standaloneDemo)
  const [view, setView] = useState<View>('overview')
  const [scope, setScope] = useState('global')
  const [branch, setBranch] = useState('main')
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [mobile, setMobile] = useState(false)
  const [palette, setPalette] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [refresh, setRefresh] = useState(0)
  const [expired, setExpired] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [panel, setPanel] = useState(true)
  const drawer = useRef<HTMLElement>(null)
  const menuToggle = useRef<HTMLButtonElement>(null)
  const auth = Boolean(token || sample)
  const reload = () => setRefresh((refresh) => refresh + 1)
  const call = useCallback<Requester>(
    async (path, method, body, headers, signal) => {
      if (sample) return demo(path, method, body, headers, signal)
      try {
        return await request(token, path, method, body, headers, signal)
      } catch (error) {
        if (!signal?.aborted && error instanceof ApiError && error.status === 401) {
          setToken((current) => (current === token ? '' : current))
          setExpired(true)
          setSelection(null)
        }
        throw error
      }
    },
    [sample, token],
  )
  const { settings, setSettings, appearanceSync } = useAppearance(call, Boolean(token) && !sample)
  const t: Translate = (en, ru) => (settings.language === 'ru' ? ru : en)
  const projects = useLoad(auth ? `${sample}:${refresh}:${token}` : '', (signal) =>
    auth ? call<string[]>('/v1/projects', 'GET', undefined, undefined, signal) : undefined,
  )

  useEffect(() => {
    const root = document.documentElement
    root.lang = settings.language
    root.dataset.theme = settings.customTheme ? 'custom' : settings.theme
    root.dataset.accent = settings.accent
    root.dataset.density = settings.density
    root.dataset.font = settings.font
    root.style.fontSize = (14 * settings.scale) / 100 + 'px'
    try {
      localStorage.setItem('memrova-appearance', JSON.stringify(settings))
    } catch {
      /* preference is optional */
    }
    if (!settings.customTheme) return
    const { colors, scheme } = themeAppearance(settings.customTheme)
    root.style.setProperty('color-scheme', scheme)
    for (const [token, value] of Object.entries(colors)) root.style.setProperty(`--${token}`, value)
    return () => {
      root.style.removeProperty('color-scheme')
      for (const token of Object.keys(colors)) root.style.removeProperty(`--${token}`)
    }
  }, [settings])
  useEffect(() => {
    if (mobile) drawer.current?.querySelector<HTMLElement>('button[aria-current="page"], button')?.focus()
  }, [mobile])
  function dismissNavigation() {
    setMobile(false)
    requestAnimationFrame(() => menuToggle.current?.focus())
  }
  useEffect(() => {
    const wide = matchMedia('(min-width: 791px)')
    const network = () => {
      setOnline(navigator.onLine)
      if (navigator.onLine) reload()
    }
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (!document.querySelector('dialog[open]')) setPalette(true)
      } else if (
        event.key === 'Escape' &&
        !document.querySelector('dialog[open]') &&
        menuToggle.current?.getAttribute('aria-expanded') === 'true'
      ) {
        dismissNavigation()
      }
    }
    const resize = () => {
      if (wide.matches) setMobile(false)
    }
    window.addEventListener('keydown', shortcut)
    window.addEventListener('online', network)
    window.addEventListener('offline', network)
    wide.addEventListener('change', resize)
    return () => {
      window.removeEventListener('keydown', shortcut)
      window.removeEventListener('online', network)
      window.removeEventListener('offline', network)
      wide.removeEventListener('change', resize)
    }
  }, [])

  function navigate(next: View) {
    setView(next)
    setSelection(null)
    setMobile(false)
  }
  function selectScope(value: string) {
    setScope(value)
    setSelection(null)
    setMobile(false)
  }
  function leave() {
    if (token) void request(token, '/v1/web/logout', 'POST', {}).catch(() => undefined)
    setToken('')
    setSample(false)
    setExpired(false)
    setQuery('')
    setBranch('main')
    setScope('global')
    navigate('overview')
  }
  const title = views.find((row) => row[0] === view)!
  const scopeName = scope === 'global' ? t('Global', 'Общая область') : scope.slice(8)
  const active = (next: View) => (view === next ? 'active' : '')
  return (
    <div className={`app ${collapsed ? 'collapsed' : ''}`}>
      {!mobile && (
        <a
          className="skip-link"
          href="#workspace"
          onClick={(event) => {
            event.preventDefault()
            document.getElementById('workspace')?.focus()
          }}
        >
          {t('Skip to content', 'Перейти к содержимому')}
        </a>
      )}
      {mobile && (
        <button
          className="overlay"
          onClick={dismissNavigation}
          aria-label={t('Dismiss navigation', 'Закрыть навигацию')}
        />
      )}
      <aside
        ref={drawer}
        id="workspace-nav"
        className={`sidebar ${mobile ? 'open' : ''}`}
        aria-label={t('Workspace navigation', 'Навигация рабочей области')}
      >
        <button className="brand" aria-label="Memrova" onClick={() => navigate('overview')}>
          <img src="/memrova.svg" alt="" />
          <span>Memrova</span>
        </button>
        {auth && (
          <>
            <nav aria-label={t('Workspace', 'Рабочая область')}>
              <div className="nav-label">{t('Workspace', 'Рабочая область')}</div>
              {views.slice(0, 6).map(([id, en, ru, Icon]) => (
                <button
                  key={id}
                  title={t(en, ru)}
                  aria-label={t(en, ru)}
                  className={`nav-item ${active(id)}`}
                  aria-current={view === id ? 'page' : undefined}
                  onClick={() => navigate(id)}
                >
                  <Icon size={17} />
                  <span>{t(en, ru)}</span>
                </button>
              ))}
            </nav>
            <nav aria-label={t('Projects', 'Проекты')}>
              <div className="nav-label">
                {t('Projects', 'Проекты')}
                <button
                  className="icon"
                  title={t('Manage projects', 'Управление проектами')}
                  aria-label={t('Manage projects', 'Управление проектами')}
                  onClick={() => navigate('projects')}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
              <button
                className={`nav-item ${scope === 'global' ? 'scope-active' : ''}`}
                aria-label={t('Global', 'Общая область')}
                aria-current={scope === 'global' ? 'true' : undefined}
                onClick={() => selectScope('global')}
              >
                <Globe2 size={16} />
                <span>{t('Global', 'Общая область')}</span>
              </button>
              {projects.data?.map((id) => (
                <button
                  key={id}
                  className={`nav-item ${scope === `project:${id}` ? 'scope-active' : ''}`}
                  onClick={() => selectScope(`project:${id}`)}
                  title={id}
                  aria-label={id}
                  aria-current={scope === `project:${id}` ? 'true' : undefined}
                >
                  <Folder size={16} />
                  <span>{id}</span>
                </button>
              ))}
            </nav>
            <nav aria-label={t('Management', 'Управление')}>
              <div className="nav-label">{t('Management', 'Управление')}</div>
              {views.slice(6).map(([id, en, ru, Icon]) => (
                <button
                  key={id}
                  title={t(en, ru)}
                  aria-label={t(en, ru)}
                  className={`nav-item ${active(id)}`}
                  aria-current={view === id ? 'page' : undefined}
                  onClick={() => navigate(id)}
                >
                  <Icon size={17} />
                  <span>{t(en, ru)}</span>
                </button>
              ))}
            </nav>
          </>
        )}
        <div className="side-bottom">
          <button
            className="nav-item"
            onClick={() => setSettings({ ...settings, language: settings.language === 'ru' ? 'en' : 'ru' })}
            title={t('Change language', 'Сменить язык')}
            aria-label={t('Change language', 'Сменить язык')}
          >
            <Globe2 size={17} />
            <span>
              {t('English', 'Русский')} <small>{t('EN', 'RU')}</small>
            </span>
          </button>
          {auth && !standaloneDemo && (
            <button
              className="nav-item"
              onClick={leave}
              title={sample ? t('Exit demo', 'Выйти из демо') : t('Sign out', 'Выйти')}
              aria-label={sample ? t('Exit demo', 'Выйти из демо') : t('Sign out', 'Выйти')}
            >
              <LogOut size={17} />
              <span>{sample ? t('Exit demo', 'Выйти из демо') : t('Sign out', 'Выйти')}</span>
            </button>
          )}
        </div>
      </aside>
      <div className="frame" inert={mobile}>
        <header className="topbar">
          <button
            ref={menuToggle}
            className="icon mobile-toggle"
            onClick={() => setMobile(!mobile)}
            aria-expanded={mobile}
            aria-controls="workspace-nav"
            aria-label={t('Navigation', 'Навигация')}
          >
            <Menu size={19} />
          </button>
          <button
            className="icon desktop-toggle"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={t('Toggle sidebar', 'Свернуть или раскрыть навигацию')}
          >
            <Menu size={17} />
          </button>
          <div className="crumb">
            <span>{auth ? scopeName : 'Memrova'}</span>
            {auth && (
              <>
                <ChevronRight size={14} />
                <strong>{t(title[1], title[2])}</strong>
              </>
            )}
          </div>
          <div className="top-actions">
            {auth && (
              <button
                className="top-search button"
                aria-label={t('Search workspace', 'Поиск в рабочей области')}
                onClick={() => setPalette(true)}
              >
                <SearchIcon size={16} />
                <span>{t('Search workspace', 'Поиск в рабочей области')}</span>
                <kbd>
                  <Command size={11} /> K
                </kbd>
              </button>
            )}
            {auth && (
              <button
                className="icon inspector-toggle"
                aria-pressed={panel}
                onClick={() => setPanel(!panel)}
                title={t('Toggle inspector', 'Показать или скрыть инспектор')}
                aria-label={t('Toggle inspector', 'Показать или скрыть инспектор')}
              >
                <PanelRight size={18} />
              </button>
            )}
            <span className={`connection ${online ? 'up' : ''}`}>
              <i />
              {!online
                ? t('Offline', 'Нет сети')
                : sample
                  ? t('Demo', 'Демо')
                  : auth
                    ? t('Owner session', 'Сессия владельца')
                    : t('Signed out', 'Нет сессии')}
            </span>
          </div>
        </header>
        {auth ? (
          <>
            {!online && (
              <div className="notice offline" role="status">
                {t(
                  'The browser is offline. Refresh after reconnecting.',
                  'Браузер вне сети. Обновите данные после подключения.',
                )}
              </div>
            )}
            <div className="work-area">
              <main className="workspace" id="workspace" tabIndex={-1}>
                <div className="page-head">
                  <div>
                    <h1>{t(title[1], title[2])}</h1>
                    <p>{descriptions(t)[view]}</p>
                  </div>
                  {![
                    'analytics',
                    'settings',
                    'backups',
                    'diagnostics',
                    'devices',
                    'integrations',
                    'projects',
                    'activity',
                  ].includes(view) && (
                    <label className="branch">
                      <GitBranch size={16} />
                      <span className="sr-only">{t('Branch', 'Ветка')}</span>
                      <input
                        value={branch}
                        maxLength={256}
                        onChange={(event) => {
                          setBranch(event.target.value)
                          setSelection(null)
                        }}
                      />
                    </label>
                  )}
                </div>
                <Workbench
                  key={JSON.stringify([
                    sample,
                    scope,
                    view,
                    view === 'inspector' || view === 'conversations' ? branch.trim() || 'main' : '',
                  ])}
                  {...{
                    t,
                    call,
                    scope,
                    branch: branch.trim() || 'main',
                    setBranch,
                    view,
                    query,
                    setQuery,
                    selection,
                    setSelection,
                    navigate,
                    selectScope,
                    projectIds: projects.data,
                    projectError: projects.error,
                    refresh,
                    reload,
                    sample,
                    settings,
                    setSettings,
                    appearanceSync,
                    online,
                  }}
                />
              </main>
              {panel && (
                <aside className="inspector" aria-label={t('Inspector', 'Инспектор')}>
                  <div className="inspector-head">
                    <PanelRight size={16} />
                    <strong>{t('Inspector', 'Инспектор')}</strong>
                    <button
                      className="icon"
                      onClick={() => setPanel(false)}
                      aria-label={t('Close inspector', 'Закрыть инспектор')}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <div className="inspector-inner">
                    <div className="parameter">
                      <span>{t('Scope', 'Область')}</span>
                      <code>{scopeName}</code>
                    </div>
                    <div className="parameter">
                      <span>{t('Branch', 'Ветка')}</span>
                      <code>{branch || 'main'}</code>
                    </div>
                    {selection ? (
                      <>
                        <div className="parameter">
                          <span>{t('Selected object', 'Выбранный объект')}</span>
                          <span>
                            {selection.kind === 'source'
                              ? t('Source', 'Источник')
                              : selection.kind === 'memory'
                                ? t('Memory record', 'Запись памяти')
                                : selection.kind === 'graph-node'
                                  ? t('Graph node', 'Узел графа')
                                  : t('Context', 'Контекст')}
                          </span>
                        </div>
                        <div className="inspector-selection">
                          {selection.kind === 'source'
                            ? (selection.message ?? selection.id)
                            : selection.kind === 'memory'
                              ? selection.item.payload.body
                              : selection.id}
                        </div>
                      </>
                    ) : (
                      <div className="inspector-empty">
                        <CircleHelp size={18} />
                        <p>
                          {t(
                            'Select a message or memory to inspect its source.',
                            'Выберите сообщение или запись памяти, чтобы открыть источник.',
                          )}
                        </p>
                      </div>
                    )}
                    <button className="button w-full" onClick={() => navigate('inspector')}>
                      {t('Open context inspector', 'Открыть инспектор контекста')}
                    </button>
                  </div>
                </aside>
              )}
            </div>
          </>
        ) : (
          <main id="workspace" className="login-area" tabIndex={-1}>
            <Login
              t={t}
              expired={expired}
              login={(value) => {
                setToken(value)
                setExpired(false)
                setQuery('')
                setScope('global')
                navigate('overview')
              }}
              openDemo={() => {
                setSample(true)
                setExpired(false)
                setQuery('')
                setScope('global')
                navigate('overview')
              }}
            />
          </main>
        )}
      </div>
      {palette && auth && (
        <Palette
          t={t}
          close={() => setPalette(false)}
          search={(value) => {
            setQuery(value)
            navigate('search')
            setPalette(false)
          }}
          navigate={(next) => {
            navigate(next)
            setPalette(false)
          }}
        />
      )}
    </div>
  )
}

function descriptions(t: Translate): Record<View, string> {
  return {
    overview: t(
      'Continue your work with its decisions, sources, and next steps.',
      'Продолжайте работу с сохранёнными решениями, источниками и следующими шагами.',
    ),
    search: t(
      'Find messages and memory with their original evidence.',
      'Находите сообщения и записи памяти с первоисточниками.',
    ),
    conversations: t(
      'Browse history and open individual source messages.',
      'Просматривайте историю и открывайте исходные сообщения.',
    ),
    memory: t(
      'Review the decisions and facts available to this branch.',
      'Просматривайте решения и факты, доступные в этой ветке.',
    ),
    graph: t(
      'Explore relationships between available memory entries.',
      'Изучайте связи между доступными записями памяти.',
    ),
    timeline: t(
      'Review dated revisions of the selected memory entry.',
      'Просматривайте датированные версии выбранной записи памяти.',
    ),
    projects: t(
      'Choose or create an isolated workspace.',
      'Выберите или создайте изолированное рабочее пространство.',
    ),
    devices: t(
      'Manage devices authorized to access this server.',
      'Управляйте устройствами, которым разрешён доступ к серверу.',
    ),
    activity: t(
      'Review the last device contact reported by the server.',
      'Проверьте время последнего обращения устройств к серверу.',
    ),
    inspector: t(
      'Prepare or inspect context, including its delivery and limits.',
      'Подготовьте или проверьте контекст, включая доставку и ограничения.',
    ),
    analytics: t(
      'Review stored history and context delivery across the selected workspace.',
      'Просматривайте статистику сохранённой истории и доставки контекста в выбранной области.',
    ),
    integrations: t('Check the features advertised by this server.', 'Проверьте доступные функции сервера.'),
    backups: t(
      'Check encrypted snapshots for the whole server.',
      'Проверьте зашифрованные копии всего сервера.',
    ),
    diagnostics: t(
      'Check the connection and search capabilities.',
      'Проверьте подключение и возможности поиска.',
    ),
    settings: t('Adjust appearance, text size and language.', 'Настройте внешний вид, размер текста и язык.'),
  }
}

function readWebCredentials() {
  const values = new URLSearchParams(location.hash.slice(1))
  return { ticket: values.get('login'), initData: values.get('tgWebAppData') }
}

function Login({
  t,
  expired,
  login,
  openDemo,
}: {
  t: Translate
  expired: boolean
  login: (token: string) => void
  openDemo: () => void
}) {
  const [password, setPassword] = useState('')
  const [credentials, setCredentials] = useState(readWebCredentials)
  const [error, setError] = useState<unknown>()
  useEffect(() => {
    function capture() {
      const current = readWebCredentials()
      if (current.ticket === null && current.initData === null) return
      history.replaceState(null, '', location.pathname + location.search)
      setCredentials(current)
      setError(undefined)
    }
    capture()
    window.addEventListener('hashchange', capture)
    return () => window.removeEventListener('hashchange', capture)
  }, [])
  const [attempt, setAttempt] = useState(0)
  const mode = useLoad(String(attempt), async (signal) => {
    const response = await request<{ mode: string }>('', '/v1/web/mode', 'GET', undefined, undefined, signal)
    if (response?.mode !== 'password' && response?.mode !== 'link' && response?.mode !== 'mini')
      throw new ApiError(502, 'server_error')
    return response.mode
  })
  const [busy, setBusy] = useState(false)
  const entry =
    (mode.data === 'password' || mode.data === 'link') && credentials.ticket
      ? { ticket: credentials.ticket }
      : (mode.data === 'password' || mode.data === 'mini') && credentials.initData
        ? { initData: credentials.initData }
        : null
  const passwordEntry = mode.data === 'password' && !entry
  const restricted = mode.data === 'link' || mode.data === 'mini'
  const guide =
    mode.data === 'link'
      ? t(
          'Send /login in a private chat with your Memrova bot, then open the panel link it sends.',
          'Отправьте /login в личном чате с ботом Memrova и откройте ссылку на панель.',
        )
      : mode.data === 'mini'
        ? t(
            'Send /login in a private chat with your Memrova bot, then open the panel in Telegram.',
            'Отправьте /login в личном чате с ботом Memrova и откройте панель в Telegram.',
          )
        : entry
          ? 'ticket' in entry
            ? t('Confirm sign-in with this one-time link.', 'Подтвердите вход по одноразовой ссылке.')
            : t('Confirm sign-in through Telegram.', 'Подтвердите вход через Telegram.')
          : t('Sign in with your server owner password.', 'Войдите с паролем владельца сервера.')
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || (!entry && !passwordEntry)) return
    setBusy(true)
    setError(undefined)
    try {
      const { csrf } = await request<{ csrf: string }>('', '/v1/web/login', 'POST', entry ?? { password })
      setPassword('')
      // Some engines store Secure cookies on loopback HTTP but omit them on the next request.
      // Check the protected endpoint before mounting any owner views or requesting project data.
      if (entry) setCredentials({ ticket: null, initData: null })
      try {
        await request(csrf, '/v1/capabilities')
      } catch (error) {
        setError(
          error instanceof ApiError && error.status === 401
            ? new ApiError(401, 'session_unavailable')
            : error,
        )
        return
      }
      login(csrf)
    } catch (error) {
      const declined = error instanceof ApiError && error.status === 401
      if (declined) setAttempt((value) => value + 1)
      setError(entry && declined ? new ApiError(401, 'web_entry_rejected') : error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="login-card card">
      <img className="login-logo" src="/memrova.svg" alt="" />
      <h1>{t('Sign in to Memrova', 'Вход в Memrova')}</h1>
      {mode.data && <p>{guide}</p>}
      {expired && (
        <div className="notice" role="status">
          {t('Your session expired. Sign in again.', 'Сессия истекла. Войдите снова.')}
        </div>
      )}
      {mode.error !== undefined && (
        <ErrorState t={t} error={mode.error} retry={() => setAttempt((value) => value + 1)} />
      )}
      {!mode.data && mode.error === undefined && (
        <div className="notice" role="status">
          {t('Checking sign-in mode…', 'Проверяем способ входа…')}
        </div>
      )}
      {error !== undefined && <ErrorState t={t} error={error} />}
      {(entry || passwordEntry) && (
        <form onSubmit={submit}>
          {passwordEntry && (
            <label>
              {t('Owner password', 'Пароль владельца')}
              <input
                type="password"
                autoComplete="current-password"
                required
                maxLength={512}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          )}
          <button className="button primary w-full" disabled={busy}>
            {busy
              ? t('Signing in…', 'Вход…')
              : entry
                ? 'ticket' in entry
                  ? t('Redeem sign-in link', 'Войти по ссылке')
                  : t('Sign in with Telegram', 'Войти через Telegram')
                : t('Sign in', 'Войти')}
          </button>
        </form>
      )}
      {restricted && (
        <p>
          {t(
            'To restore password sign-in, stop the Memrova server, run the command below, then start it again.',
            'Чтобы вернуть вход по паролю, остановите сервер Memrova, выполните команду ниже и запустите сервер снова.',
          )}
          <br />
          <code>memrova admin web mode password</code>
        </p>
      )}
      {entry && mode.data === 'password' && (
        <button
          className="button w-full"
          disabled={busy}
          onClick={() => {
            setCredentials({ ticket: null, initData: null })
            setError(undefined)
          }}
        >
          {t('Use owner password', 'Войти с паролем владельца')}
        </button>
      )}
      <button className="button w-full" onClick={openDemo} disabled={busy}>
        {t('Explore synthetic demo', 'Открыть синтетическое демо')}
      </button>
    </section>
  )
}

function Palette({
  t,
  close,
  search,
  navigate,
}: {
  t: Translate
  close: () => void
  search: (value: string) => void
  navigate: (view: View) => void
}) {
  const [value, setValue] = useState('')
  return (
    <Layer title={t('Command palette', 'Палитра команд')} close={close}>
      <form
        className="toolbar"
        onSubmit={(event) => {
          event.preventDefault()
          search(value)
        }}
      >
        <label className="sr-only" htmlFor="palette-search">
          {t('Search workspace', 'Поиск в рабочей области')}
        </label>
        <input
          id="palette-search"
          data-dialog-focus
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={t('Search or jump to a view', 'Найти запись или открыть экран')}
        />
        <button className="button primary">{t('Search', 'Поиск')}</button>
      </form>
      <div className="palette-options">
        {views
          .filter(([, en, ru]) => t(en, ru).toLowerCase().includes(value.toLowerCase()))
          .map(([id, en, ru, Icon]) => (
            <button className="nav-item" key={id} onClick={() => navigate(id)}>
              <Icon size={16} />
              <span>{t(en, ru)}</span>
              <ChevronDown size={12} />
            </button>
          ))}
      </div>
    </Layer>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && !standaloneDemo && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/memrova-sw.js').catch(() => undefined)
}
