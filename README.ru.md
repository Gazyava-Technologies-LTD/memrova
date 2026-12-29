# Memrova — One memory. Every agent.

Бесплатная долговременная память AI-агентов на вашем сервере. Gazyava Technologies LTD, [Apache-2.0](LICENSE). [English](README.md)

Это исходники неопубликованной альфа-версии. При [повторной живой проверке](docs/acceptance-recheck.md) Claude Code и Codex по одному слову «продолжай» восстановили задачу друг друга, указали источник и предупредили об отсутствующем файле. Клиенты работали в двух изолированных профилях Linux на одном компьютере с удалённым сервером. Передавайте сами файлы через Git. Другие форматы ходов и два физических клиентских компьютера ещё предстоит проверить.

![Обзор задачи и источников на синтетических данных](docs/images/overview.png)

## Быстрый старт

Используйте Node 24.22.3 LTS, pnpm 11.25.0 и OpenSSL для тестов TLS. Из корня исходников выполните следующие команды.

```sh
pnpm install --frozen-lockfile
pnpm check
export MEMROVA_HOME="$(mktemp -d)"
pnpm memrova migrate first second --json
pnpm memrova status --json
pnpm memrova server setup --lang ru
pnpm memrova server start --web
```

Пароль владельца от 12 символов вводится скрыто. Панель доступна по выведенному адресу, по умолчанию порт 3917. Есть русский интерфейс и отдельные демонстрационные данные. Остановка через Ctrl+C. Для длительного хранения вместо временной папки задайте закрытый каталог на локальном диске.

## Второе устройство

В другом терминале владельца выполните `pnpm memrova projects add export` и `pnpm memrova server pair`. На каждом устройстве в отдельном каталоге данных запустите `pnpm memrova setup --name workstation`. Код одноразовый, действует пять минут. Для удалённого сервера нужен доверенный TLS, укажите `--url https://your-server.example`. На Linux требуется разблокированный Secret Service. Вне loopback сервис запускается с `--host 0.0.0.0 --cert FILE --key FILE`.

Одна служба может [собирать несколько профилей](docs/sources.md) в одном проекте. Запустите её с `--sources /path/to/sources.json` и проверьте каждый источник командой `memrova collectors --json` из разрешённого корня.

Автоматическая передача контекста в [OpenCode](docs/opencode-context.md) и [Gemini CLI](docs/gemini-registration.md#optional-startup-context) включается отдельно. При этом агент может отправить текст своему провайдеру модели даже при `--local`.

Для [сбора истории Gemini CLI](docs/gemini-live.md) передайте службе `--source gemini-cli --profile NAME --path /path/to/.gemini --harness-version 0.74.1`. Используйте корневой каталог профиля с файлом projects.json.

Для [непрерывного сбора OpenCode](docs/opencode-live.md) добавьте службе `--source opencode --profile NAME --path DB --harness-version VERSION`. Поддержаны версии 1.19.6 и 2.6.7. Укажите файл SQLite выбранного профиля.

Служба работает в foreground. Команда `pnpm memrova daemon --project export --root "$PWD" --branch main` обслуживает один корень. Git-ветка определяется при каждом запросе, параметр служит запасным вариантом. В другом терминале с тем же MEMROVA_HOME используйте `pnpm memrova context`, `pnpm memrova search JSONL` или `pnpm memrova queue --project export`. Сохранить задачу можно через `handoff save`. С флагом [`--auto-checkpoint`](docs/registration.md#automatic-transcript-recovery) служба сама подхватывает последний обмен из разрешённого журнала Claude Code или [Codex exec](docs/codex-recovery.md). В Codex CLI 0.172.0-alpha.2 поддержан ход с одним запросом, итоговым ответом и ограниченным набором завершённых вызовов инструментов. Цитаты из него помечаются как непроверенные. Установка MCP не доказывает, что агент вызвал инструмент. Команда [inspect-context](docs/inspect-context.md) показывает последний локальный отчёт хука. Команда [sync-report](docs/sync-report.md) помогает сверить историю на двух устройствах и сервере без вывода текста сообщений. Для проверки трёх сохранённых отчётов выполните `memrova sync-report compare server.json a.json b.json`.

В [панели](docs/panel.md) можно открыть источник, сравнить версии записи на две даты, подготовить экспорт контекста и создать резервную копию. Сервер поддерживает [ежедневные зашифрованные копии и отдельную выгрузку в S3](docs/operations.md#scheduled-and-manual-online-backups). Для Linux есть [регистрация файла службы systemd](docs/autostart.md). Включение службы остаётся за владельцем.

## Приватность и ограничения

Сервер читает синхронизированные данные. Сквозного шифрования нет. Для автономной работы используйте отдельный каталог и флаг `--local` при импорте и запуске службы. Сбор начинается после явного выбора источника. Флаги `--private` и `--paused` исключают записи, замеченные работающим сборщиком. Они не стирают прежнюю историю. Старую историю импортируйте только с разрешения владельца. Автоматический фильтр секретов может ошибаться. Не подключайте чувствительные проекты.

[Источники и импорт](docs/import-exports.md) · [Регистрация в профилях](docs/registration.md) · [Перенос и резервирование](docs/operations.md) · [Проверки](docs/validation.md) · [Состояние работы](SESSION.md)

Проверены Linux x64, установка и откат пакета на Windows x64 и изолированный сервер на VPS. Опубликованы [замеры качества поиска](docs/retrieval-quality.md) и [условия переноса текстовых вложений](docs/portable-attachments.md). В [очереди](TASKS.md) остаются macOS, ARM, включение служб при входе, часть адаптеров, полная аналитика, внешний S3, Telegram и проверка на минимальной физической конфигурации.
