import type { Analytics } from './api'
import type { Translate } from './main'
import './storage-chart.css'

type Points = Analytics['usage']['storage_history']

export function StorageChart({ t, points }: { t: Translate; points: Points }) {
  const measured = points?.filter(({ bytes }) => bytes !== null).length ?? 0
  if (!points?.length || !measured)
    return <p>{t('No storage measurements yet.', 'Пока нет замеров размера базы.')}</p>

  const locale = t('en', 'ru')
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const integer = new Intl.NumberFormat(locale)
  const noData = t('No data', 'Нет данных')
  const label = (day: string) => date.format(new Date(day))
  const maximum = Math.max(1, ...points.map(({ bytes }) => bytes ?? 0))
  const scale = [
    { divider: 1024 ** 4, unit: t('TiB', 'ТиБ') },
    { divider: 1024 ** 3, unit: t('GiB', 'ГиБ') },
    { divider: 1024 ** 2, unit: t('MiB', 'МиБ') },
    { divider: 1024, unit: t('KiB', 'КиБ') },
    { divider: 1, unit: t('B', 'Б') },
  ].find(({ divider }) => maximum >= divider)!
  const inUnits = (bytes: number) => compact.format(bytes / scale.divider) + ' ' + scale.unit
  return (
    <figure className="storage-chart">
      <figcaption>
        {t(
          'Database and SQLite WAL for the selected scope, measured once per day (UTC). Gaps indicate missing measurements.',
          'База и журнал SQLite WAL выбранной области. Один замер в день (UTC). Пропуски означают, что замера не было.',
        )}
      </figcaption>
      <div className="storage-chart-plot" aria-hidden="true">
        <div className="storage-chart-axis">
          <span>{inUnits(maximum)}</span>
          <span>{inUnits(0)}</span>
        </div>
        <div
          className="storage-chart-bars"
          style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
        >
          {points.map(({ day, bytes }) => (
            <span
              key={day}
              className={bytes === null ? 'storage-chart-gap' : 'storage-chart-bar'}
              style={bytes === null ? undefined : { height: `${(bytes / maximum) * 100}%` }}
              title={label(day) + ' · ' + (bytes === null ? noData : inUnits(bytes))}
            />
          ))}
        </div>
        <div className="storage-chart-dates">
          <time dateTime={points[0].day}>{label(points[0].day)}</time>
          <time dateTime={points[points.length - 1].day}>{label(points[points.length - 1].day)}</time>
        </div>
      </div>
      <details>
        <summary>{t('Daily measurements table', 'Таблица замеров по дням')}</summary>
        <table>
          <caption>{t('Daily database size measurements', 'Размер базы данных по дням')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('Date (UTC)', 'Дата (UTC)')}</th>
              <th scope="col">{t('Size (bytes)', 'Размер (байты)')}</th>
            </tr>
          </thead>
          <tbody>
            {points.map(({ day, bytes }) => (
              <tr key={day}>
                <th scope="row">
                  <time dateTime={day}>{label(day)}</time>
                </th>
                <td>{bytes === null ? noData : integer.format(bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
