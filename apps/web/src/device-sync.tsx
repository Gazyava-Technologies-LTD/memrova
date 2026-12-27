import { useEffect, useState } from 'react'
type DeviceSyncStatus = {
  state: 'pending' | 'acknowledged' | 'expired' | 'revoked'
  expires_at: string
  acknowledged_at: string | null
  stream: string | null
  rejected: number | null
  conflicts: number | null
}
import type { Requester } from './api'
import { ErrorState, type Translate } from './main'

export function DeviceSync({
  id,
  call,
  t,
  online,
}: {
  id: string
  call: Requester
  t: Translate
  online: boolean
}) {
  const [record, setRecord] = useState<DeviceSyncStatus | null>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const path = '/v1/devices/' + encodeURIComponent(id) + '/sync'
  useEffect(() => {
    if (!online || busy || error || record?.state !== 'pending') return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      call<DeviceSyncStatus | null>(path, 'GET', undefined, undefined, signal).then(
        (next) => {
          if (!signal.aborted) setRecord(next)
        },
        (failure) => {
          if (!signal.aborted) setError(failure)
        },
      )
    }, 2500)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [record, call, path, busy, error, online])
  async function check(request: boolean) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      setRecord(await call<DeviceSyncStatus | null>(path, request ? 'POST' : 'GET'))
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const time = (date: string) => new Date(date).toLocaleString(t('en', 'ru'))
  return (
    <>
      <div className="toolbar">
        <button
          className="button"
          disabled={!online || busy || record?.state === 'pending'}
          onClick={() => void check(true)}
        >
          {t('Request sync', 'Запросить синхронизацию')}
        </button>
        <button className="button" disabled={!online || busy} onClick={() => void check(false)}>
          {t('Check request', 'Проверить запрос')}
        </button>
      </div>
      <div role="status" className="meta">
        {record === null && t('No sync requested.', 'Запросов ещё не было.')}
        {record?.state === 'pending' &&
          t('Waiting for the active project. Expires ', 'Ожидаем ответ по активному проекту до ') +
            time(record.expires_at)}
        {record?.state === 'expired' && t('Expired without confirmation.', 'Срок истёк без подтверждения.')}
        {record?.state === 'revoked' && t('Device access revoked.', 'Доступ устройства отозван.')}
        {record?.state === 'acknowledged' && (
          <>
            {t('Daemon confirmed', 'Служба подтвердила')} · {record.stream} · {time(record.acknowledged_at!)}
            <br />
            {t('Rejected', 'Отклонено')} · {record.rejected} · {t('Conflicts', 'Конфликты')} ·{' '}
            {record.conflicts}
          </>
        )}
      </div>
      {error !== undefined && <ErrorState t={t} error={error} retry={() => void check(false)} />}
    </>
  )
}
