import type { LocalEmbedding } from './index.js'

// An offline baseline for development terminology. Each row is a sparse
// concept dimension. A trailing * denotes a stem. It has no general language
// understanding. Replace with a versioned local encoder for broader domains.
const terms = [
  'file files файл*',
  'path paths directory folder каталог* директори* путь пути папк*',
  'archive архив*',
  'backup backups резервн* бэкап*',
  'restore recover recovery rollback откат* восстанов*',
  'deploy deployment развер* выклад*',
  'build compile compilation сборк* компиляц*',
  'test tests testing тест* проверк*',
  'error failure failed ошибка ошибк* сбой*',
  'timeout timedout таймаут* ожидани*',
  'retry retries повтор*',
  'permission permissions forbidden access доступ* разрешени* прав*',
  'user users пользовател*',
  'login authentication login вход* аутентификац*',
  'device devices устройств*',
  'profile profiles профил*',
  'project projects проект*',
  'branch branches ветк* веток',
  'commit commits коммит*',
  'merge merged слияни*',
  'conflict conflicts конфликт*',
  'release version versions версия верси* релиз*',
  'upgrade update updates обновлен*',
  'install installation установ*',
  'migration migrate миграц*',
  'data данн*',
  'database databases db баз* бд',
  'schema схем*',
  'table tables таблиц*',
  'query queries request requests запрос*',
  'response result results ответ* результат*',
  'memory ram память памят*',
  'storage drive disk diskspace диск* хранилищ*',
  'cache caching кеш* кэш*',
  'index indexing индекс*',
  'search find lookup поиск* найти',
  'history transcript истор*',
  'chat conversation dialog диалог* бесед* чат*',
  'message messages сообщени*',
  'export exporting экспорт* выгруз*',
  'import importing импорт* загруз*',
  'queue queues pending очеред*',
  'synchronization sync синхрон*',
  'offline disconnected офлайн* автономн*',
  'online connection connect подключ* соединени*',
  'server servers сервер*',
  'client clients клиент*',
  'network networks сеть сет*',
  'port ports порт*',
  'certificate certificates сертификат*',
  'configuration config settings настройк* конфигурац*',
  'key keys ключ*',
  'security secure безопасность безопасн* защит*',
  'privacy private приват* конфиденциальн*',
  'delete deletion remove erase удал*',
  'audit log logs logging лог* журнал*',
  'notification notifications alert alerts уведомлен* предупрежден*',
  'limit quota limits квот* ограничен* лимит*',
  'price billing budget cost бюджет* стоимост* цен* оплат*',
  'performance speed latency slow производительност* скорост* задержк* медленн*',
  'format formats формат*',
  'image images picture pictures изображен* картинк*',
  'attachment attachments вложен*',
  'task tasks ticket tickets задач*',
  'plan planning roadmap план*',
  'documentation docs manual документац* руководств*',
  'language translation locale localization язык* перевод* локализац*',
  'browser browsers браузер*',
  'theme themes color colors тем* цвет*',
  'model models модел*',
  'embedding embeddings vector vectors эмбеддинг* вектор*',
  'context контекст*',
  'source sources evidence источни* доказательств*',
  'agent agents агент*',
  'rule rules policy политик* правил*',
].map((row) => row.split(' '))

export const localConcepts: LocalEmbedding = {
  model: 'memrova-ru-en-concepts-v1',
  dimension: terms.length,
  encode(text: string) {
    const words = new Set(
      text
        .normalize('NFKC')
        .toLowerCase()
        .replaceAll('ё', 'е')
        .match(/[\p{L}\p{N}]+/gu),
    )
    return Float32Array.from(terms, (row) =>
      Number(
        row.some((term) => {
          if (!term.endsWith('*')) return words.has(term)
          const prefix = term.slice(0, -1)
          for (const word of words) if (word.startsWith(prefix)) return true
          return false
        }),
      ),
    )
  },
}
