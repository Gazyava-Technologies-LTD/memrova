import { useRef, useState, type ChangeEvent, type CSSProperties } from 'react'
import type { Translate } from './main'
import {
  currentTheme,
  parseTheme,
  themeAppearance,
  themeExamples,
  themeSizeLimit,
  themeTokens,
  type ThemePalette,
  type ThemeResult,
} from './theme'

type Props = {
  t: Translate
  active?: ThemePalette
  apply: (palette: ThemePalette) => void
  reset: () => void
}

function themeError(error: Extract<ThemeResult, { error: unknown }>['error'], t: Translate) {
  switch (error.kind) {
    case 'size':
      return t('Theme JSON can be up to 4 KB.', 'Размер JSON темы — до 4 КБ.')
    case 'json':
      return t('Enter valid JSON.', 'Введите корректный JSON.')
    case 'shape':
      return t(
        'Enter a JSON object with at least one theme token.',
        'Введите JSON-объект хотя бы с одним токеном темы.',
      )
    case 'duplicate':
      return t('Each theme token can appear once.', 'Каждый токен темы можно указать один раз.')
    case 'unknown':
      return t('The theme contains an unknown token.', 'Тема содержит неизвестный токен.')
    case 'color':
      return t(
        `Use a hex color for ${error.token}, such as #345 or #334455.`,
        `Задайте цвет ${error.token} в формате HEX, например #345 или #334455.`,
      )
    case 'contrast': {
      const ratio = (Math.floor(error.ratio * 100) / 100).toFixed(2)
      return t(
        `Low contrast for ${error.foreground} on ${error.background} (${ratio}:1). Minimum ${error.minimum}:1.`,
        `Низкий контраст ${error.foreground} на фоне ${error.background} (${ratio.replace('.', ',')}:1). Минимум ${error.minimum}:1.`,
      )
    }
  }
}

function ThemePreview({ palette, t }: { palette: ThemePalette; t: Translate }) {
  const { colors, scheme } = themeAppearance(palette)
  const style = {
    colorScheme: scheme,
    ...Object.fromEntries(Object.entries(colors).map(([name, value]) => [`--${name}`, value])),
  } as CSSProperties
  return (
    <section className="theme-preview" aria-label={t('Theme preview', 'Предпросмотр темы')} style={style}>
      <div className="theme-preview-surface">
        <h3>{t('Theme preview', 'Предпросмотр темы')}</h3>
        <p>{t('Workspace note', 'Заметка в рабочей области')}</p>
        <p className="meta">{t('Saved just now', 'Сохранено только что')}</p>
        <div className="toolbar">
          <span className="button primary">{t('Primary action', 'Основное действие')}</span>
          <span className="button theme-preview-focus">{t('Keyboard focus', 'Фокус клавиатуры')}</span>
        </div>
        <div className="theme-preview-status">
          <span>{t('Success', 'Готово')}</span>
          <span>{t('Warning', 'Предупреждение')}</span>
          <span>{t('Error', 'Ошибка')}</span>
        </div>
      </div>
    </section>
  )
}

export function CustomTheme({ t, active, apply, reset }: Props) {
  const [draft, setDraft] = useState(() => (active ? JSON.stringify(active, null, 2) : ''))
  const [result, setResult] = useState<ThemeResult>()
  const [notice, setNotice] = useState<'loaded' | 'applied' | 'removed'>()
  const [fileError, setFileError] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const readId = useRef(0)
  const preview = result && 'palette' in result ? result.palette : undefined
  const alert = result && 'error' in result ? themeError(result.error, t) : undefined
  const status =
    notice === 'loaded'
      ? t('JSON file loaded.', 'Файл JSON загружен.')
      : notice === 'applied' && active
        ? t('Custom theme applied.', 'Пользовательская тема применена.')
        : notice === 'removed'
          ? t('Custom theme removed.', 'Пользовательская тема сброшена.')
          : preview
            ? t('Contrast check passed.', 'Проверка контраста пройдена.')
            : ''

  function edit(value: string) {
    readId.current++
    setDraft(value)
    setResult(undefined)
    setNotice(undefined)
    setFileError(false)
  }

  function example(scheme: keyof typeof themeExamples) {
    const source = JSON.stringify(themeExamples[scheme], null, 2)
    edit(source)
    setResult(parseTheme(source, currentTheme()))
  }

  async function loadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const run = ++readId.current
    setResult(undefined)
    setNotice(undefined)
    setFileError(false)
    if (file.size > themeSizeLimit) {
      setResult({ error: { kind: 'size' } })
      return
    }
    try {
      const source = await file.text()
      if (run !== readId.current) return
      edit(source)
      setNotice('loaded')
    } catch {
      if (run === readId.current) setFileError(true)
    }
  }

  return (
    <section className="card theme-editor">
      <div className="card-title">
        <h2>{t('Custom theme', 'Пользовательская тема')}</h2>
      </div>
      <p className="meta">
        {t(
          'Use a JSON object with hex colors. Omitted tokens keep their current colors.',
          'Используйте JSON-объект с цветами в формате HEX. Пропущенные токены сохранят текущие цвета.',
        )}
      </p>
      <details className="explanation">
        <summary>{t('Allowed tokens', 'Допустимые токены')}</summary>
        <code>{themeTokens.join(', ')}</code>
      </details>
      <div className="toolbar">
        <button className="button" onClick={() => example('light')}>
          {t('Light example', 'Светлый пример')}
        </button>
        <button className="button" onClick={() => example('dark')}>
          {t('Dark example', 'Тёмный пример')}
        </button>
        <button className="button" onClick={() => fileInput.current?.click()}>
          {t('Open JSON file', 'Открыть файл JSON')}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => void loadFile(event)}
        />
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setNotice(undefined)
          setFileError(false)
          setResult(parseTheme(draft, currentTheme()))
        }}
      >
        <label>
          {t('Theme JSON', 'JSON темы')}
          <textarea
            aria-label={t('Theme JSON', 'JSON темы')}
            rows={7}
            maxLength={themeSizeLimit}
            value={draft}
            onChange={(event) => edit(event.target.value)}
          />
        </label>
        {preview && <ThemePreview palette={preview} t={t} />}
        {(alert || fileError) && (
          <div className="notice error" role="alert">
            {alert ?? t('Unable to read the selected file.', 'Не удалось прочитать выбранный файл.')}
          </div>
        )}
        {status && (
          <div className="meta theme-status" role="status">
            {status}
          </div>
        )}
        <div className="toolbar">
          <button className="button" disabled={!draft.trim()}>
            {t('Preview JSON', 'Предпросмотр JSON')}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!preview}
            onClick={() => {
              if (preview) {
                apply(preview)
                setNotice('applied')
              }
            }}
          >
            {t('Apply theme', 'Применить тему')}
          </button>
          {active && (
            <button
              type="button"
              className="button"
              onClick={() => {
                reset()
                edit('')
                setNotice('removed')
              }}
            >
              {t('Remove custom theme', 'Сбросить пользовательскую тему')}
            </button>
          )}
        </div>
      </form>
    </section>
  )
}
