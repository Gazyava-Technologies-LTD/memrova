# Contributing to Memrova

Use a separate checkout with synthetic projects, transcripts and account settings. Read the [architecture](ARCHITECTURE.md), the repository instructions in `AGENTS.md` and the relevant contract in `docs/`. The Russian project notes in `SPEC.md`, `SESSION.md` and `TASKS.md` track requirements and evidence. Write code, comments and user documentation in English. Keep the two README setup examples in sync.

## Reproduce a change

Use Node.js 24.22.3 and pnpm 11.25.0. Linux x64 covers the Unix socket, system keyring and collector paths. The panel demo runs without any of them.

```sh
pnpm install --frozen-lockfile
pnpm demo
```

Stop the demo with Ctrl+C. For a bug, start with a test that reproduces it. For a feature, cover a successful operation and a refusal or recovery case. Keep destructive and network tests confined to disposable fixtures.

```sh
pnpm check
pnpm check:public
npm run check:pack
```

`pnpm check` builds the CLI and web panel, runs unit tests and exercises compiled commands. `pnpm check:public` inspects tracked paths and local documentation links, compares README commands and flags selected credential formats. Review the actual diff and any new files as well. The packaging check inspects a local npm archive without publishing it.

## Exercise the UI

Set `CHROMIUM_PATH` to a local Chromium executable. If you need a browser, the following commands install the Playwright browser and select it in a POSIX shell. Run from the repository root after `pnpm check`.

```sh
pnpm --filter @memrova/web exec playwright install chromium
export CHROMIUM_PATH="$(cd apps/web && node -p "require('playwright').chromium.executablePath()")"
pnpm test:browser
```

For Firefox and WebKit, see the [additional browser checks](docs/panel.md#browser-checks). For the isolated Linux package installation and recovery tests, see [acceptance](docs/acceptance.md). For optional bot work, use the [local relay tests](docs/telegram-relay.md) with a simulated Telegram API.

## Share evidence

Include the failing case, fix, OS, tool versions, commands, results, skips and remaining limits. Distinguish model responses from synthetic transports. Keep secrets, profiles, private transcripts, logs and deployment details out of Git and public reports. Follow the [security policy](SECURITY.md) for private reports. Contributions are licensed under [Apache 2.0](LICENSE).
