import { expect, test } from 'vitest'
import { connect } from '../packages/database/index.js'
import { messageSchema } from '../packages/database/messages.js'
import { syncSchema } from '../packages/sync/schema.js'
import { applyOwner } from '../packages/sync/write.js'
import { indexPending, localConcepts, searchMemories } from '../packages/search/index.js'

// Versioned smoke benchmark. Small, synthetic and in-domain, not a held-out
// evaluation of a general multilingual model or the million-message load test.
const corpus = {
  build: 'Fix E204 on compile in src/build.ts by enabling strictNullChecks.',
  reload: 'Apply new server configuration via scripts/reload-server.sh.',
  repair: 'Resolve SQLITE_CORRUPT by restoring the database backup.',
  cert: 'TLS certificate renewal lives in ops/renew.ts.',
  cursor: 'CursorExpired means a sync client must reload its snapshot.',
  schedule: 'Sync offline devices by draining the retry queue.',
  search: 'Search chat messages with a compact FTS5 index.',
  policy: 'Exclude private files from the archive and audit logs.',
  branch: 'Handle branch conflicts before the merge.',
  price: 'Limit model costs with a monthly budget.',
  release: 'Pin the release version in package.json.',
  perms: 'Users need permission to access browser history.',
  limit: 'Ограничение памяти при экспорте файлов в JSONL.',
  notify: 'Уведомления об ошибках подключения сети.',
  consent: 'Разрешение владельца на импорт истории чата.',
  rollback: 'Откат миграции схемы базы данных.',
  monitor: 'Скорость обработки очереди на сервере.',
  onboarding: 'Установка клиента и настройка профиля.',
  context: 'Источники контекста задач агента.',
  cache: 'Очистка кеша изображений после удаления вложений.',
  test: 'Сбой тестов при сборке на Windows.',
  graph: 'Граф зависимостей между пакетами в монорепозитории.',
  locale: 'Перевод настроек темы на русский язык.',
  timeout: 'Повтор запроса при таймауте.',
  restore: 'Восстановление файлов из резервной копии.',
}
const queries: Record<string, [string, keyof typeof corpus | null][]> = {
  exact: [
    ['E204', 'build'],
    ['scripts/reload-server.sh', 'reload'],
    ['SQLITE_CORRUPT', 'repair'],
    ['ops/renew.ts', 'cert'],
    ['CursorExpired', 'cursor'],
    ['FTS5', 'search'],
    ['JSONL', 'limit'],
    ['package.json', 'release'],
    ['strictNullChecks', 'build'],
    ['src/build.ts', 'build'],
  ],
  paraphrase: [
    ['how to retry after disconnect', 'schedule'],
    ['lookup conversation text', 'search'],
    ['branch collision', 'branch'],
    ['what is our monthly spend', 'price'],
    ['who can view past websites', 'perms'],
    ['настройки сервера', 'reload'],
    ['автоповтор по истечении времени', 'timeout'],
    ['параметры учётной записи', 'onboarding'],
    ['ошибка при компиляции', 'test'],
    ['скорость очереди', 'monitor'],
  ],
  ru_en: [
    ['резервная копия базы', 'repair'],
    ['сертификат', 'cert'],
    ['синхронизация офлайн устройств', 'schedule'],
    ['как найти сообщения', 'search'],
    ['приватные журналы', 'policy'],
    ['слияние веток', 'branch'],
    ['бюджет моделей', 'price'],
    ['версия релиза', 'release'],
    ['права доступа к истории браузера', 'perms'],
    ['конфигурация сервера', 'reload'],
  ],
  en_ru: [
    ['file export memory', 'limit'],
    ['network error notifications', 'notify'],
    ['chat history import', 'consent'],
    ['schema migration rollback', 'rollback'],
    ['server queue performance', 'monitor'],
    ['client profile installation', 'onboarding'],
    ['agent task context sources', 'context'],
    ['image cache deletion', 'cache'],
    ['theme translation', 'locale'],
    ['request timeout retry', 'timeout'],
  ],
  scope: [
    ['latest JSONL', 'limit'],
    ['Windows', 'test'],
    ['FTS5 search', 'search'],
    ['сервере', 'monitor'],
    ['резервной копии', 'restore'],
  ],
  unknown: [
    ['quantum gravity', null],
    ['рододендрон', null],
    ['PAPER_9008', null],
    ['vacation calendar', null],
    ['расстояние до луны', null],
  ],
}

test('v1: compare FTS and concept vectors at rank 5 in a shared cache', () => {
  const { db, vectorVersion } = connect(':memory:')
  try {
    db.exec(messageSchema + syncSchema)
    const source = 'f'.repeat(64)
    const stream = 'project:bench'
    for (const key of [stream, 'project:other']) {
      const msg = {
        id: source,
        conversation_id: source,
        native_key: source,
        native_id: source,
        role: 'user',
        profile: 'default',
        source: 'test',
        seq: 1,
        kind: 'text',
        origin_type: 'log',
        redacted_text: 'Synthetic fixture',
        occurred_at: '2026-01-01T00:00:00Z',
      }
      expect(
        applyOwner(db, key, {
          type: 'message.put',
          entity_id: source,
          op_id: 'original',
          base_rev: null,
          payload: msg,
        }).outcome,
      ).toBe('applied')
      for (const [id, body] of Object.entries(corpus)) {
        const payload = { kind: 'fact', status: 'unverified', body, evidence: [{ message_id: source }] }
        const op = { type: 'memory.create', entity_id: id, op_id: id, base_rev: null, payload }
        expect(applyOwner(db, key, { ...op, entity_id: key === stream ? id : 'blocked-' + id }).outcome).toBe(
          'applied',
        )
        expect(
          applyOwner(db, key, {
            ...op,
            entity_id: 'old-' + id,
            op_id: 'old-' + id,
            payload: { ...payload, status: 'outdated' },
          }).outcome,
        ).toBe('applied')
      }
      expect(indexPending(db, key, { branch: 'main', limit: 100 })).toBe(Object.keys(corpus).length)
    }
    function measure(model?: typeof localConcepts) {
      let answered = 0,
        correct = 0,
        reciprocal = 0,
        unknownHits = 0
      const groups: Record<string, string> = {}
      for (const [group, items] of Object.entries(queries)) {
        let count = 0,
          total = 0
        for (const [query, target] of items) {
          const { hits } = searchMemories(db, stream, { query, branch: 'main', limit: 5 }, model)
          const ids = hits.map((hit) => hit.entity_id)
          expect(ids.every((id) => Object.hasOwn(corpus, id))).toBe(true)
          if (target === null) {
            if (ids.length) unknownHits++
            continue
          }
          const rank = 1 + ids.indexOf(target)
          answered++
          if (rank > 0) {
            count++
            correct++
            total += 1 / rank
            reciprocal += 1 / rank
          }
        }
        groups[group] =
          group === 'unknown'
            ? unknownHits + ' false positives'
            : count + '/' + items.length + ' MRR@5 ' + (total / items.length).toFixed(3)
      }
      return {
        answered,
        correct,
        recallAt5: correct / answered,
        mrrAt5: reciprocal / answered,
        unknownHits,
        groups,
      }
    }
    const fts = measure()
    const hybrid = measure(localConcepts)
    console.log(JSON.stringify({ version: 1, vectorVersion, fts, hybrid }))
    expect(fts.answered).toBe(45)
    expect(hybrid.unknownHits).toBe(0)
    if (vectorVersion) expect(hybrid.recallAt5).toBeGreaterThan(fts.recallAt5)
    else expect(hybrid).toEqual(fts)
  } finally {
    db.close()
  }
})
