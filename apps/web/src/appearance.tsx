import { useEffect, useRef, useState } from 'react'
import { appearanceResult, type Appearance } from '../../../packages/core/appearance'
import { ApiError, type Requester } from './api'
import { storedTheme } from './theme'
import type { Translate } from './main'

export const defaults: Appearance = {
  theme: 'dark',
  accent: 'violet',
  language: 'en',
  density: 'comfortable',
  font: 'inter',
  scale: 100,
}

function preferences(): Appearance {
  let value: Partial<Appearance> = {}
  try {
    value = JSON.parse(localStorage.getItem('memrova-appearance') || '{}') ?? {}
  } catch {
    // Appearance must also work when browser storage is disabled.
  }
  return {
    theme: value.theme === 'light' || value.theme === 'system' ? value.theme : 'dark',
    accent:
      value.accent === 'mint' || value.accent === 'blue' || value.accent === 'amber'
        ? value.accent
        : 'violet',
    language: value.language === 'ru' ? 'ru' : 'en',
    density: value.density === 'compact' ? 'compact' : 'comfortable',
    font: value.font === 'system' || value.font === 'mono' ? value.font : 'inter',
    scale: value.scale === 90 || value.scale === 110 || value.scale === 125 ? value.scale : 100,
    customTheme: storedTheme(value.customTheme),
  }
}

type State = 'local' | 'initial' | 'syncing' | 'saved' | 'offline' | 'conflict'
type Controls = {
  edit: (next: Appearance) => void
  refresh: () => void
  resolve: (local: boolean) => void
}

export function useAppearance(call: Requester, signedIn: boolean) {
  const [settings, display] = useState(preferences)
  const [state, setState] = useState<State>('local')
  const sync = useRef<Controls | null>(null)
  useEffect(() => {
    if (!signedIn) {
      setState('local')
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let revision = 0
    let pending: Appearance | undefined
    let busy = false
    let conflict = false
    // A single request in flight keeps quick edits ordered. A read that started
    // before an edit can never replace that edit or advance its base revision.
    async function exchange() {
      if (busy || conflict || signal.aborted) return
      if (!navigator.onLine) return setState('offline')
      busy = true
      try {
        do {
          const sent = pending
          if (sent) setState('syncing')
          const result = appearanceResult.parse(
            await call(
              '/v1/appearance',
              sent ? 'POST' : 'GET',
              sent && { revision, settings: sent },
              undefined,
              AbortSignal.any([signal, AbortSignal.timeout(15000)]),
            ),
          )
          if (signal.aborted) return
          if (!sent && pending) continue
          revision = result.revision
          if (sent === pending) {
            pending = undefined
            if (result.settings) display(result.settings)
            setState(result.settings ? 'saved' : 'initial')
          }
        } while (pending)
      } catch (error) {
        if (signal.aborted) return
        conflict = error instanceof ApiError && error.code === 'appearance_changed'
        setState(conflict ? 'conflict' : 'offline')
      } finally {
        busy = false
      }
    }
    async function resolve(local: boolean) {
      if (!conflict || busy) return
      busy = true
      const previousEdit = pending
      try {
        const remote = appearanceResult.parse(
          await call(
            '/v1/appearance',
            'GET',
            undefined,
            undefined,
            AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          ),
        )
        if (signal.aborted) return
        revision = remote.revision
        conflict = false
        if (!local && pending === previousEdit) {
          pending = undefined
          display(remote.settings ?? defaults)
          setState(remote.settings ? 'saved' : 'initial')
        }
      } catch {
        if (!signal.aborted) setState('conflict')
      } finally {
        busy = false
      }
      if (pending) void exchange()
    }
    sync.current = {
      edit(next) {
        pending = next
        void exchange()
      },
      refresh: exchange,
      resolve,
    }
    setState('syncing')
    void exchange()
    const tick = () => {
      if (!document.hidden) void exchange()
    }
    const timer = window.setInterval(tick, 30000)
    window.addEventListener('focus', tick)
    window.addEventListener('online', tick)
    document.addEventListener('visibilitychange', tick)
    return () => {
      controller.abort()
      sync.current = null
      window.clearInterval(timer)
      window.removeEventListener('focus', tick)
      window.removeEventListener('online', tick)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [call, signedIn])
  function setSettings(next: Appearance) {
    display(next)
    sync.current?.edit(next)
  }
  return {
    settings,
    setSettings,
    appearanceSync: {
      state,
      refresh: () => sync.current?.refresh(),
      resolve: (local: boolean) => sync.current?.resolve(local),
    },
  }
}

export type AppearanceSync = ReturnType<typeof useAppearance>['appearanceSync']

export function AppearanceStatus({ sync, t }: { sync: AppearanceSync; t: Translate }) {
  const labels = {
    local: t('Demo changes stay in this browser.', 'Изменения в демо остаются в этом браузере.'),
    initial: t('Changes will sync across your devices.', 'Изменения будут доступны на всех устройствах.'),
    saved: t('Synced across devices.', 'Синхронизировано между устройствами.'),
    syncing: t('Syncing appearance…', 'Синхронизация оформления…'),
    offline: t('Sync unavailable. This tab will retry.', 'Связи нет. Вкладка повторит попытку.'),
    conflict: t(
      'Appearance changed on another device. Choose which settings to keep.',
      'Настройки изменились на другом устройстве. Выберите, что сохранить.',
    ),
  }
  return (
    <div className="toolbar">
      <span role="status" className="meta">
        {labels[sync.state]}
      </span>
      {sync.state === 'offline' && (
        <button className="button" onClick={sync.refresh}>
          {t('Retry', 'Повторить')}
        </button>
      )}
      {sync.state === 'conflict' && (
        <>
          <button className="button" onClick={() => sync.resolve(false)}>
            {t('Use server settings', 'Загрузить с сервера')}
          </button>
          <button className="button" onClick={() => sync.resolve(true)}>
            {t('Replace with this appearance', 'Заменить текущим оформлением')}
          </button>
        </>
      )}
    </div>
  )
}
