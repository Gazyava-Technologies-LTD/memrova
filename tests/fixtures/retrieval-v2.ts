// Synthetic project notes and manually labelled information needs.
export const corpusVersion = '2.0.0'
export const mainProject = 'project:harbor'
export const similarProject = 'project:harbor-demo'

export type Entry = {
  id: string
  body: string
  source: string
  stream?: string
  branch?: string
  worktree?: string
  device?: string
  state?: 'outdated' | 'conflict' | 'deleted' | 'corrected-source' | 'expired' | 'branch-source'
  superseded?: string
}

function note(
  id: string,
  body: string,
  source: string,
  options?: Omit<Entry, 'id' | 'body' | 'source'>,
): Entry {
  return { id, body, source, ...options }
}

export const entries = [
  note(
    'exact-cursor',
    'CURSOR_GAP means the subscriber missed a retained event. Fetch a fresh snapshot before resuming the stream.',
    'After truncating the retained events, the subscriber emitted CURSOR_GAP. A full snapshot let it resume at revision 418.',
  ),
  note(
    'exact-font',
    'Размер буфера шрифтов задаётся в ui/render/glyph-cache.ts. На мобильных используется предел в 512 глифов.',
    'Согласовали для телефона 512 глифов, правка параметра находится в ui/render/glyph-cache.ts.',
  ),
  note(
    'exact-sqlite',
    'SQLITE_BUSY_SNAPSHOT requires restarting the whole read transaction. Busy timeout cannot rescue an old snapshot.',
    'The second writer advanced the snapshot while our reader held it. Retrying only the statement kept returning SQLITE_BUSY_SNAPSHOT.',
  ),
  note(
    'exact-driver',
    'На стенде флаг --mock-clock останавливает виртуальное время. Количество повторов он не меняет.',
    'Указали --mock-clock, затем вручную перевели часы на 300 мс. Сработал только просроченный таймер.',
  ),
  note(
    'exact-layout',
    'ui/render/glyph-cache.css sets the font preview dimensions. The preview stretches to fill its tile.',
    'The preview tests verified the 48-pixel tile geometry from ui/render/glyph-cache.css.',
  ),
  note(
    'exact-pairing',
    'PAIRING_REPLAY indicates that a one-time registration link was already redeemed. The owner needs to issue another link.',
    'QA opened the same link twice. Only the first redemption succeeded, and the second returned PAIRING_REPLAY.',
  ),
  note(
    'exact-lint',
    'E_LINT_PARITY означает, что pre-commit запустился с другим набором правил, чем CI.',
    'У CI и локального запуска отличаются версии правил. Сравнение выдало E_LINT_PARITY.',
  ),
  note(
    'exact-telemetry',
    'The environment variable HARBOR_TRACE_SAMPLE controls the local trace sampling fraction. Its default is zero.',
    'For the developer trace demo we set HARBOR_TRACE_SAMPLE to 0.02 and verified samples stayed on the machine.',
  ),
  note(
    'exact-grant',
    'Проверка прав WorkspaceGrantV3 хранит область действия вместе с продолжительностью разрешения.',
    'Третий формат разрешения WorkspaceGrantV3 прошёл тест с двумя независимыми workspace.',
  ),
  note(
    'exact-manifest',
    'The release channel configuration lives in ops/release/channels.toml. The beta channel is excluded from automatic promotion.',
    'Reviewed the delta in ops/release/channels.toml. Only the stable lane advances automatically.',
  ),
  note(
    'same-pager',
    'The on-call engineer receives an alert after two consecutive readiness failures. A single failure is logged quietly.',
    'We simulated one failed readiness probe with no notification. The next failed probe paged the engineer.',
  ),
  note(
    'same-deadline',
    'A timeout during the signing request does not release the reserved budget. The provider might still report a charge.',
    'The adapter stopped responding after dispatch. We kept the reservation until the invoice could be reconciled.',
  ),
  note(
    'same-history',
    'Archived browser session history survives a restart. Clearing profile data removes it.',
    'The URLs were still visible after reopening the browser. Deleting the profile made the timeline disappear.',
  ),
  note(
    'same-runaround',
    'Рабочий обход при ошибке печати: отключить двусторонний режим драйвера до обновления прошивки.',
    'Полосы пропали после перехода на одностороннюю печать. После обновления можно вернуть обычный режим.',
  ),
  note(
    'same-fallback',
    'Клиент использует только фоновые повторы при недоступности сервера. Первый сбой не блокирует редактор.',
    'Отключили сервер на минуту. Пока соединения не было, можно было печатать. Доставка прошла после подключения.',
  ),
  note(
    'same-redaction',
    'The policy drops private attachments before indexing. A log records the exclusion count without storing filenames.',
    'The private screenshot was absent from the index. The audit entry reported one rejected attachment and no path.',
  ),
  note(
    'same-rollup',
    'Latency is summarized as p95 of successful queries. Initial warm-up measurements are discarded.',
    'The benchmark removed the ten cold observations and computed the 95th percentile of the remaining successful requests.',
  ),
  note(
    'same-worktree',
    'Тесты на временном worktree выполняются с фиксацией версии схемы. Смена ветки во время прогона запрещена.',
    'Прогон в соседней рабочей копии получил отдельную точку фиксации. Повторный запуск проверил тот же снимок.',
  ),
  note(
    'same-delivery',
    'The sync worker keeps operations pending until the server confirms receipt. An interrupted connection does not clear the queue.',
    'We broke the connection after sending three operations. All three waited in the outbox until a successful acknowledgement.',
  ),
  note(
    'same-upload',
    'Пакет отчёта разбивается перед отправкой на части по 4 МиБ. Повтор загружает только незавершённую часть.',
    'Передача оборвалась на третьей части. Две предыдущие повторно не передавались.',
  ),
  note(
    'cross-pagination',
    'Source citations are available from the search result by opening the original conversation at its anchor.',
    'The source link from the result opened the right message on the third page of the conversation.',
  ),
  note(
    'cross-publish',
    'The release version is read from the build metadata. A channel promotion must never change this version.',
    'The version remained 1.4.2 when the package moved from preview to stable.',
  ),
  note(
    'cross-boot',
    'Install the client before creating the device profile. Old device names are kept during an upgrade.',
    'The upgrade found the existing profile and kept its device display name.',
  ),
  note(
    'cross-verifier',
    'The test that detects an expired certificate rotates a local fixture before retrying the handshake.',
    'After replacing the expired fixture certificate, the trust test completed without weakening verification.',
  ),
  note(
    'cross-collision',
    'A parallel branch merge that changes the same database migration requires manual conflict resolution.',
    'Both branches assigned the same number to different schema changes. The owner picked the order after resolving the conflict.',
  ),
  note(
    'cross-numbers',
    'The archived export format includes integer decimal amounts. Do not write floating-point currency amounts.',
    'The comparison contained identical totals in all exported records when using minor units.',
  ),
  note(
    'cross-port',
    'The server binds the maintenance port to loopback. Remote clients use the normal public endpoint.',
    'On the test host, maintenance was reachable from localhost only. A remote health probe hit the public listener.',
  ),
  note(
    'cross-transport',
    'A sync client reconnects after going offline and drains pending messages in the original order.',
    'All four queued messages appeared at the receiver in the order written once the offline device reconnected.',
  ),
  note(
    'cross-conversation',
    'The imported transcript uses the original message IDs. This lets the importer deduplicate messages on repeat.',
    'The second import of the conversation added zero messages because all native message IDs already existed.',
  ),
  note(
    'cross-vectors',
    'Embedding dimensions and model version belong in the index. Incompatible vectors require a separate reindex.',
    'The reader skipped the prior model vectors after the upgrade, and the reindex populated its own set.',
  ),
  note(
    'reverse-config',
    'Конфигурация темы браузера хранится локально. Цветовая схема переключается отдельно для каждого профиля.',
    'В двух профилях настроили разные цвета. После перезапуска браузер восстановил каждую тему.',
  ),
  note(
    'reverse-restore',
    'Восстановление файлов из резервной копии проверяет целостность до замены. Повреждённый архив оставляет текущие файлы на месте.',
    'Испортили байт в копии. Проверка отклонила её, прежние файлы сохранились.',
  ),
  note(
    'reverse-limit',
    'Бюджет моделей считается по проектам. При исчерпании лимита запросы отклоняются до вызова провайдера.',
    'Проект израсходовал дневной лимит. Дополнительный запрос завершился без отправки модели.',
  ),
  note(
    'reverse-login',
    'Вход с новым устройством требует разрешения владельца. Время жизни ссылки аутентификации составляет пять минут.',
    'Новая машина вошла за четыре минуты. Ещё одну ссылку через шесть минут отклонили.',
  ),
  note(
    'reverse-cleanup',
    'Удаление вложения также очищает кеш его изображения. Миниатюра не возвращается после перезапуска.',
    'После удаления в архиве и в кеше не осталось тестового изображения. Повторный запуск не вернул миниатюру.',
  ),
  note(
    'reverse-schedule',
    'Для задач фонового планировщика ограничиваем повторы и храним причину последней ошибки.',
    'Повторяющийся сбой оставил запись в очереди после третьей попытки. Диагностика показала причину.',
  ),
  note(
    'reverse-notify',
    'Уведомление о низком месте на диске отправляется один раз при переходе ниже лимита.',
    'Запас уменьшили ниже порога на пять минут. Получили одно предупреждение, повторов не было.',
  ),
  note(
    'reverse-locale',
    'Перевод интерфейса включает настройки и ошибки. Документация остаётся на языке выбранной страницы.',
    'Выбрали русский в панели. Переводы найдены для всех полей настройки и сообщений об ошибках.',
  ),
  note(
    'reverse-cache',
    'Поиск по истории чата использует индекс сообщений. Полный текст диалога остаётся в основной таблице.',
    'Перестроили поисковый индекс. При чтении беседы исходные сообщения совпали побайтово.',
  ),
  note(
    'reverse-stage',
    'При выкладке новая сборка сначала разворачивается на одном тестовом сервере. После проверки она доступна остальным.',
    'Перед передачей сборки на весь серверный парк сначала подтвердили запуск одного экземпляра.',
  ),
  note(
    'scope-rate',
    'The webhook retry limit in Harbor is four attempts. Use jitter after the second refusal.',
    'The Harbor partner receiver returned 503. We stopped after the fourth attempt and recorded one failed delivery.',
    { branch: 'main' },
  ),
  note(
    'scope-queue',
    'The Blue worktree has a dedicated shadow queue for checkpoint replay. It uses a fresh namespace.',
    'In the Blue checkout we replayed a checkpoint and its output did not advance the main queue.',
    { branch: 'main', worktree: 'blue' },
  ),
  note(
    'scope-path',
    'The ARM workstation writes build artifacts to out/linux-arm64. That directory belongs to the local device profile.',
    'The workstation compile finished and wrote all three artifacts under out/linux-arm64.',
    { device: 'bench-a' },
  ),
  note(
    'scope-drain',
    'В ветке main обработка очереди останавливается после завершения текущего задания. Это защищает частично выполненную работу.',
    'На main запрос остановки пришёл во время задачи. Завершилось одно активное задание, остальные ждали.',
    { branch: 'main' },
  ),
  note(
    'scope-rate-window',
    'The retention window for webhook delivery receipts in Harbor is seven days. It does not set the retry limit.',
    'Retention removed receipts older than seven days. It left the retry counter untouched.',
  ),
  note(
    'scope-report',
    'Журнал аудита хранит номера данных запуска в основном проекте. Сырые значения конфигурации туда не копируются.',
    'В журнале запуска нашли только номер набора данных, настройки не были опубликованы.',
  ),
  note(
    'scope-export',
    'The main project export archive uses UTF-8 with no byte order mark. The client handles empty exports.',
    'Read the first bytes of a nonempty export and saw no BOM. The empty archive opened as expected.',
  ),
  note(
    'current-schema',
    'The catalogue schema now requires a region for each depot. Existing rows default to the warehouse region.',
    'The new migration backfilled all twelve depots and refused a row with an empty region.',
    { superseded: 'The catalogue schema accepts depots without a region. The identifier is sufficient.' },
  ),
  note(
    'current-backup',
    'Nightly backup files are kept for 28 days after the regional restore drill. Earlier policies no longer apply.',
    'Recovery passed on a 26-day-old copy. The scheduled job removed only copies older than four weeks.',
  ),
  note(
    'current-gateway',
    'Шлюз webhook теперь подтверждает приём только после записи задания в очередь. Потеря процесса после подтверждения безопасна.',
    'Завершили процесс сразу после подтверждения. Новая копия нашла то же задание в устойчивой очереди.',
  ),
  note(
    'current-layout',
    'Current dashboard widgets use a two-column layout starting at 900px. Below that width they stack.',
    'The approved responsive layout stacks at 899 pixels and changes to two columns at 900 pixels.',
  ),
  note(
    'current-logout',
    'После выхода сбрасываем локальный ключ сеанса без повторного запуска клиента. Кеш настроек профиля сохраняется.',
    'Вышли из учётной записи в активном окне. Следующее обращение запросило вход, настройки не сбросились.',
  ),
  note(
    'current-token',
    'The document preview shares a download grant that expires after ten minutes. It cannot be reused after that window.',
    'We opened previews on either side of the ten-minute boundary. The first worked and the second required a new grant.',
  ),
  note(
    'current-invoice',
    'Счёт за индексирование резервируется по верхней оценке до отправки задания. Неизвестный итог оставляет резерв удержанным.',
    'На тестовом провайдере оплата пришла с задержкой, поэтому резерв индексирования сохранился до сверки.',
  ),
  // Open near-neighbours and candidates that must never enter the requested ranking.
  note(
    'near-snapshot',
    'The status page refreshes its snapshot after a successful connectivity check. It keeps the old panel visible while fetching.',
    'We observed one new status snapshot after re-enabling the network. The subscriber stream was disabled.',
  ),
  note(
    'near-font-windows',
    'The desktop font preview defaults to a doubled scale on high DPI screens. This scales pixels independently of the glyph cache.',
    'Our high DPI preview had twice as many pixels as the 1x render. Cache size did not change.',
  ),
  note(
    'near-cert-install',
    'A client certificate is provisioned on the build host during installation and checked at service startup.',
    'The build host loaded its client certificate from the system store at the next startup.',
  ),
  note(
    'near-project-retry',
    'Harbor demo webhook retry limit is eighty attempts; the rate policy applies to this isolated sandbox.',
    'The demo partner stub was allowed eighty retries to demonstrate a long outage.',
    { stream: similarProject },
  ),
  note(
    'near-project-audit',
    'Журнал аудита показывает сырые параметры запуска и номер набора данных в демонстрационном проекте.',
    'В демонстрации открыли панель и скопировали параметры запуска из журнала.',
    { stream: similarProject },
  ),
  note(
    'near-branch-drain',
    'Для обработки очереди ветки experiment запрос остановки отменяет текущее задание немедленно.',
    'В эксперименте команда остановки прервала тестовый job на половине работы.',
    { branch: 'experiment' },
  ),
  note(
    'near-worktree-queue',
    'The Green worktree uses a shadow queue for checkpoint replay that intentionally shares the main namespace.',
    'The Green checkout replay advanced the counter in the default queue.',
    { branch: 'main', worktree: 'green' },
  ),
  note(
    'near-device-path',
    'The ARM workstation sends its build artifacts to out/linux-arm64-debug using a separate device profile.',
    'The experimental workstation build used out/linux-arm64-debug.',
    { device: 'bench-b' },
  ),
  note(
    'near-archive-branch',
    'The export archive from the Cyrillic prototype used UTF-16LE and a byte order mark.',
    'The archived patch wrote each string as UTF-16LE.',
    { state: 'branch-source' },
  ),
  note(
    'old-backup',
    'Nightly backup files were kept for three days. This was the initial policy before the regional drill.',
    'The initial three-day schedule was in the kickoff notes.',
    { state: 'outdated' },
  ),
  note(
    'old-gateway',
    'Шлюз webhook подтверждает приём до записи задания в очередь для уменьшения задержки.',
    'Рассматривался ранний ответ шлюза с последующей отложенной записью.',
    { state: 'conflict' },
  ),
  note(
    'old-layout',
    'The dashboard used a three-column layout at 900px before the owner removed this proposal.',
    'The old mock proposed three small columns at 900 pixels.',
    { state: 'deleted' },
  ),
  note(
    'old-logout',
    'После выхода локальный ключ сеанса оставался до перезапуска клиента.',
    'Черновой отчёт указал задержку до перезапуска. Позже автор исправил исходное сообщение.',
    { state: 'corrected-source' },
  ),
  note(
    'old-token',
    'The document preview grant stays open for fifteen minutes. The pilot issued this policy for one week.',
    'The fifteen-minute threshold was a temporary pilot setting.',
    { state: 'expired' },
  ),
  note(
    'no-project-rotation',
    'Harbor demo rotates the BREEZE status alias every hour.',
    'The BREEZE alias changed at 10:00 and 11:00 in the demo environment.',
    { stream: similarProject },
  ),
  note(
    'no-branch-clock',
    'Ветке experiment нужен временный флаг --warp-quarter для сдвига календаря.',
    'В экспериментальной ветке квартал переключился с флагом --warp-quarter.',
    { branch: 'experiment' },
  ),
] satisfies Entry[]

export type Group =
  | 'exact'
  | 'paraphrase'
  | 'ru-en'
  | 'en-ru'
  | 'similar-scope'
  | 'superseded'
  | 'unanswerable'
export type Query = {
  id: string
  group: Group
  language: 'en' | 'ru'
  text: string
  relevant: string[]
  scope?: { worktree?: string; device?: string }
  rationale?: string
}

function ask(
  id: string,
  group: Group,
  language: Query['language'],
  text: string,
  relevant: string[],
  options?: Pick<Query, 'scope' | 'rationale'>,
): Query {
  return { id, group, language, text, relevant, ...options }
}

// Each ID denotes one information need. Two-label queries need both sources for a complete answer.
export const queries = [
  ask('E01', 'exact', 'en', 'CURSOR_GAP', ['exact-cursor']),
  ask('E02', 'exact', 'ru', 'Где хранится настройка ui/render/glyph-cache.ts?', ['exact-font']),
  ask('E03', 'exact', 'en', 'Which recovery applies to SQLITE_BUSY_SNAPSHOT?', ['exact-sqlite']),
  ask('E04', 'exact', 'ru', 'Что отключает --mock-clock?', ['exact-driver']),
  ask('E05', 'exact', 'en', 'ui/render/glyph-cache.css', ['exact-layout']),
  ask('E06', 'exact', 'en', 'PAIRING_REPLAY', ['exact-pairing']),
  ask('E07', 'exact', 'ru', 'Почему получаю E_LINT_PARITY?', ['exact-lint']),
  ask('E08', 'exact', 'en', 'What is HARBOR_TRACE_SAMPLE?', ['exact-telemetry']),
  ask('E09', 'exact', 'ru', 'Какие поля появились в WorkspaceGrantV3?', ['exact-grant']),
  ask('E10', 'exact', 'en', 'ops/release/channels.toml', ['exact-manifest']),

  ask('P01', 'paraphrase', 'en', 'How many bad readiness probes before the engineer gets paged?', [
    'same-pager',
  ]),
  ask('P02', 'paraphrase', 'en', 'Can a hung signing call return its spending allowance immediately?', [
    'same-deadline',
  ]),
  ask(
    'P03',
    'paraphrase',
    'en',
    'Will previously visited pages still be in the browser after I close and reopen it?',
    ['same-history'],
  ),
  ask('P04', 'paraphrase', 'ru', 'Как временно убрать полосы при ошибке печати на обеих сторонах листа?', [
    'same-runaround',
  ]),
  ask('P05', 'paraphrase', 'ru', 'Можно ли дальше работать в редакторе, если отвалился сервер?', [
    'same-fallback',
  ]),
  ask('P06', 'paraphrase', 'en', 'Do confidential uploads enter the index or leave a named audit record?', [
    'same-redaction',
  ]),
  ask('P07', 'paraphrase', 'en', 'Does the p95 figure include warm-up or failed requests?', ['same-rollup']),
  ask('P08', 'paraphrase', 'ru', 'Могу ли переключить ветку в рабочей копии, пока идёт прогон тестов?', [
    'same-worktree',
  ]),
  ask(
    'P09',
    'paraphrase',
    'en',
    'Do queued writes disappear if the network drops before the acknowledgement?',
    ['same-delivery'],
  ),
  ask('P10', 'paraphrase', 'ru', 'При обрыве отправки отчёта всё пересылается заново или только часть?', [
    'same-upload',
  ]),

  ask('R01', 'ru-en', 'ru', 'Как из результатов поиска перейти к первоисточнику в диалоге?', [
    'cross-pagination',
  ]),
  ask('R02', 'ru-en', 'ru', 'Меняется ли версия релиза при переводе сборки в стабильный канал?', [
    'cross-publish',
  ]),
  ask('R03', 'ru-en', 'ru', 'Что сделать первым при установке клиента и создании профиля устройства?', [
    'cross-boot',
  ]),
  ask('R04', 'ru-en', 'ru', 'Как тест повторяет соединение после истечения срока сертификата?', [
    'cross-verifier',
  ]),
  ask('R05', 'ru-en', 'ru', 'Что делать при конфликте миграций базы во время слияния веток?', [
    'cross-collision',
  ]),
  ask('R06', 'ru-en', 'ru', 'В каком числовом формате экспортируются суммы в архив?', ['cross-numbers']),
  ask('R07', 'ru-en', 'ru', 'Доступен ли извне служебный порт сервера?', ['cross-port']),
  ask('R08', 'ru-en', 'ru', 'Сохраняется ли порядок сообщений очереди при синхронизации после офлайна?', [
    'cross-transport',
  ]),
  ask('R09', 'ru-en', 'ru', 'За счёт чего повторный импорт истории не дублирует сообщения?', [
    'cross-conversation',
  ]),
  ask('R10', 'ru-en', 'ru', 'Что будет с индексом векторов при смене размерности и версии модели?', [
    'cross-vectors',
  ]),

  ask('N01', 'en-ru', 'en', 'Can two browser profiles keep different theme settings?', ['reverse-config']),
  ask(
    'N02',
    'en-ru',
    'en',
    'What happens to live files if the backup archive fails its restore integrity check?',
    ['reverse-restore'],
  ),
  ask('N03', 'en-ru', 'en', 'Is the model contacted after the project budget limit is gone?', [
    'reverse-limit',
  ]),
  ask('N04', 'en-ru', 'en', 'How long is a new device login link valid, and who grants access?', [
    'reverse-login',
  ]),
  ask('N05', 'en-ru', 'en', 'Can an attachment thumbnail survive in the image cache after deletion?', [
    'reverse-cleanup',
  ]),
  ask('N06', 'en-ru', 'en', 'Are background task retries bounded and do we record the last error?', [
    'reverse-schedule',
  ]),
  ask('N07', 'en-ru', 'en', 'How many notifications fire while disk free space stays below its limit?', [
    'reverse-notify',
  ]),
  ask('N08', 'en-ru', 'en', 'Which settings and error texts are covered by interface localization?', [
    'reverse-locale',
  ]),
  ask(
    'N09',
    'en-ru',
    'en',
    'Where are complete chat messages kept when the history search index is rebuilt?',
    ['reverse-cache'],
  ),
  ask('N10', 'en-ru', 'en', 'How many servers receive the first build during deployment?', ['reverse-stage']),

  ask(
    'S01',
    'similar-scope',
    'en',
    'Harbor webhook policy: how many retry attempts and how long are receipts retained?',
    ['scope-rate', 'scope-rate-window'],
    {
      rationale:
        'Both the retry and retention decisions are needed. The similar project uses a different cap.',
    },
  ),
  ask(
    'S02',
    'similar-scope',
    'en',
    'Does checkpoint replay in the shadow queue share the default namespace?',
    ['scope-queue'],
    { scope: { worktree: 'blue' }, rationale: 'Only Blue has the separately reviewed configuration.' },
  ),
  ask(
    'S03',
    'similar-scope',
    'en',
    'Where does this ARM workstation put the build artifacts?',
    ['scope-path'],
    { scope: { device: 'bench-a' }, rationale: 'The other device writes to a similar directory.' },
  ),
  ask('S04', 'similar-scope', 'ru', 'Остановится ли обработка очереди сразу или после текущего задания?', [
    'scope-drain',
  ]),
  ask('S05', 'similar-scope', 'ru', 'Есть ли в журнале аудита сырые значения конфигурации запуска?', [
    'scope-report',
  ]),
  ask('S06', 'similar-scope', 'en', 'Does the export archive write a byte order mark?', ['scope-export'], {
    rationale: 'The old prototype is restricted by its original source branch.',
  }),

  ask('V01', 'superseded', 'en', 'Is region required in the catalogue schema for new depots?', [
    'current-schema',
  ]),
  ask('V02', 'superseded', 'en', 'What is the current retention for nightly backup files after the drill?', [
    'current-backup',
  ]),
  ask('V03', 'superseded', 'ru', 'Шлюз webhook подтверждает приём до или после записи в очередь?', [
    'current-gateway',
  ]),
  ask('V04', 'superseded', 'en', 'Which dashboard layout is current at 900px?', ['current-layout']),
  ask('V05', 'superseded', 'ru', 'Нужно ли перезапустить клиент, чтобы после выхода сбросился ключ сеанса?', [
    'current-logout',
  ]),
  ask('V06', 'superseded', 'en', 'How long does the document preview download grant remain usable?', [
    'current-token',
  ]),
  ask(
    'V07',
    'superseded',
    'ru',
    'Что происходит с вызовами при исчерпании бюджета проекта и с резервом на индексирование при неизвестной оплате?',
    ['current-invoice', 'reverse-limit'],
    {
      rationale:
        'The two sources separately cover dispatch refusal and settlement of an in-flight reservation.',
    },
  ),

  ask('U01', 'unanswerable', 'en', 'Which gull species breed on Skomer Island?', [], {
    rationale: 'No wildlife evidence.',
  }),
  ask('U02', 'unanswerable', 'ru', 'Какая плотность у чистого вольфрама?', [], {
    rationale: 'No materials reference.',
  }),
  ask(
    'U03',
    'unanswerable',
    'en',
    'Does HARBOR_TRACE_SAMPLE support adaptive sampling by HTTP status code?',
    [],
    { rationale: 'The known setting is a fixed fraction. The corpus contains no adaptive behavior.' },
  ),
  ask('U04', 'unanswerable', 'en', 'When does this project rotate the BREEZE status alias?', [], {
    rationale: 'Only the other project has a schedule.',
  }),
  ask('U05', 'unanswerable', 'ru', 'Для чего здесь флаг --warp-quarter?', [], {
    rationale: 'Only the experiment branch has this flag.',
  }),
  ask('U06', 'unanswerable', 'en', 'How do I fix CURSOR_LOOP after a client upgrade?', [], {
    rationale:
      'CURSOR_GAP is a different error. Neither an upgrade procedure nor a fix for CURSOR_LOOP is documented.',
  }),
  ask(
    'U07',
    'unanswerable',
    'ru',
    'Укажи паузу в миллисекундах между повторами загрузки частей отчёта.',
    [],
    { rationale: 'The upload note describes resumability and chunk size. No delay is documented.' },
  ),
  ask('U08', 'unanswerable', 'en', 'Can the invoice be split across three billing currencies?', [], {
    rationale: 'The budget and archive amount notes provide no currency-splitting policy.',
  }),
] satisfies Query[]
