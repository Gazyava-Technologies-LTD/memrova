# Contributing to Memrova

Use a separate checkout with synthetic projects, transcripts and account settings. Read the [architecture overview](docs/overview.md#architecture), the repository instructions in `AGENTS.md` and the relevant contract in `docs/`. The Russian project notes in `SPEC.md`, `SESSION.md` and `TASKS.md` track requirements and evidence. Write code, comments and user documentation in English. Keep the two README setup examples in sync.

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

`pnpm check` builds the CLI and web panel, runs unit tests and exercises compiled commands. `pnpm check:public` checks tracked paths, local Markdown links and headings, the blank bot template and matching README commands. It flags selected private file types and credential formats. It does not check remote URLs or the full Git history. Review the actual diff and new files as well. The packaging check inspects a local npm archive without publishing it.

Local Markdown links should work in the installed package too. Link to repository-only test files using the full GitHub `blob/HEAD/` URL. The checkout check resolves those references against tracked files. The archive check verifies that local links in packaged Markdown files resolve within the package.

Run `npm run check:install` after the build to exercise the package as a consumer. This includes `check:pack`, downloads the dependencies of the local archive with install scripts disabled, then uninstalls and reinstalls it offline. The test uses a temporary npm cache and synthetic databases. It checks the CLI launcher, native modules, project isolation, search after reinstall and refusal to migrate a newer schema. No keyring entries are created.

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
