# Development alpha acceptance report

See the [T01–T17 rerun](acceptance-recheck.md) for the latest live model results, operating systems and measured limits. The [first live run](validation-2026-12-29.md) and the historical table below predate that rerun.

The development alpha has no published release or paid service requirement. Tasks, histories and stress workloads used synthetic data. The owner confirmed delivery in a real private Telegram chat. The [acceptance plan](testing.md) remains the reference for outstanding tests.

## Telegram delivery, panel sessions and search

With Node 24.22.3 and pnpm 11.25.0, `pnpm check` passed on Linux x64 under WSL2 (359 passed, 3 skipped) and Windows x64 (334 passed, 28 skipped). The local package, SDK example and crash recovery passed on Linux. No additional live model calls were made. See the [one-core search results](acceptance-recheck.md#windows-process-limits).

- **T12 remains partial.** Chrome 159 passed eight suites on Windows, including [recovery from an interrupted panel upgrade](panel.md#updating-the-offline-panel). Earlier Windows runs passed five Firefox suites and two WebKit suites. The standalone demo served English and Russian data on loopback. WebKit exercised the demo and [recovery from a missing session](panel.md#browser-checks). On Ubuntu 24.04 x64, WebKit 26.0 completed password and local recovery link sign-in over trusted HTTPS. Reuse was refused in a fresh context. An installed PWA on a physical phone and a full accessibility review remain open.
- **T13 remains partial.** The owner confirmed `/status`, `/settings` and the sign-in counter from the [private relay](telegram-relay.md) in Telegram. The relay uses a local Unix socket. The main server stayed on loopback throughout the relay update. Live sign-in via a one-use link or a Mini App requires a separate trusted HTTPS setup.
- **T16 remains partial.** The [five-platform build](#package-installation) and [Linux user manager activation](autostart.md#user-manager-activation) passed. The [project schema 4 to 5 test](lifecycle.md#rollback-after-a-project-schema-change) passed on Windows x64. Desktop sign-in, service integration on Windows and macOS, and other schema transitions still need separate checks.

## Package installation

Use a fresh checkout for a release build. TypeScript can leave JavaScript and declarations from deleted modules in `dist`. A Windows working directory contained two such outputs for `packages/adapters/ledger.ts`. They were absent in a clean build. Both the npm prepack hook and the archive check now reject compiled modules without a corresponding TypeScript source. The Vite bundle has a separate check for stale entry points. Run `npm run check:install` to verify the packed files and the installed CLI.

[GitHub Actions for `018068f`](https://github.com/Gazyava-Technologies-LTD/memrova/actions/runs/52560242315) used Node.js 24.22.3 and pnpm 11.25.0. All rows cover installation of the local npm archive, CLI startup, FTS5, sqlite-vec, loading the keyring module, refusal of a newer schema and offline reinstall with unchanged databases. Test totals are per platform and exclude skipped cases.

| Runner | CPU | Passed | Skipped |
| --- | --- | ---: | ---: |
| Ubuntu 24.04 | x64 | 359 | 3 |
| Ubuntu 24.04 | ARM64 | 359 | 3 |
| Windows Server 2025 | x64 | 334 | 28 |
| macOS 15 | Intel | 345 | 17 |
| macOS 15 | Apple silicon | 345 | 17 |

An earlier run failed when temporary paths contained 8.3 aliases on Windows or the `/var` symlink on macOS. Resolving the test root before creating fixtures preserved application path checks. The Apple silicon job passed on retry after runner availability interrupted the first attempt.

At `018068f`, Windows line endings produced a different package digest. Two local builds of the same source reproduced both hashes. Of 302 files, 109 differed only by line endings and the generated panel HTML had one extra blank line. The checkout now pins LF for text. CI compares the SHA-256 digests of all five installed archives and fails if a platform is missing or differs.

## Historical baseline before the live rerun

| Tests | Evidence | Still open |
| --- | --- | --- |
| T01 | [Registration](registration.md) and [Linux unit management](autostart.md) cover repeated operations and edited files. | Actual service activation on login and other operating systems. |
| T02, T08 | [Native history](harness-checks.md), [import formats](import-exports.md) [two local devices](live-device-check.md) and [Local Only traces](local-only.md) cover selective collection, replay, rejection and local queues. | Antigravity history, more release formats, attachment storage and platform coverage beyond the [Linux Local Only trace](local-only.md). |
| T03 | Two real CLI binaries with automatic transfer in both directions for [supported turns](codex-recovery.md), a local synthetic provider, two Git clones and a local Memrova server with a separate TCP listener shut down and reopened for device B. The [native transport check](registration.md#native-client-transport-check) distinguishes delivery from model behavior. The [T03 runbook](sync-report.md) covers per-host comparison. | Two separate machines, a clean VPS, live compatible model sessions, a real host network disconnection and observation of the answer before edits. |
| T04 | The native transport test checks a linked worktree, fork, branch change, detached HEAD and two task choices. [Package roots](checkout.md) have a separate regression suite. | A real model choosing correctly or asking for clarification. Automatic multi-project setup remains limited. |
| T05–T07 | [Recovery tests](validation.md) cover partial failures, lost acknowledgements, offline conflicts, stale cursors and deletion recovery. [Process crash tests](crash-recovery.md) terminate real workers at five write boundaries. | Power loss, physical storage faults and recovery across hosts. |
| T09, T14, T15 | [Knowledge validation](knowledge-validation.md) records synthetic budget, scope, lock, duplicate suppression and refusal checks. | End-to-end behavior and reconciliation with authorized live providers. |
| T10, T11 | [Backup and transfer](operations.md) covers a consistent online boundary, verified restore, local move, rollback, portable JSONL replay, a separate [Markdown view](markdown-export.md), a [million-message restore](validation.md#large-snapshot-recovery) and verified transfer through an S3 emulator. | Attached blobs, a live storage provider, multipart S3 transfer, coordinated cutover on two real hosts. |
| T12 | [Panel tests](panel.md) in Chromium cover RU/EN, navigation, focus, errors, offline, timeline, a paginated graph beyond 100 nodes with validated source links, themes, synchronized appearance in two isolated browser contexts, [30-day disk usage](storage-history.md), source export and backup operations. | Physical phone, full accessibility review and complete analytics. |
| T13 | [Sign-in modes](client.md), [device sync commands](device-sync.md) and [notification tests](telegram-notifications.md) use synthetic signatures and a local transport replacement. | Live bot, Telegram WebView, all event types and multi-host device sync. |
| T16 | [Lifecycle](lifecycle.md) exercises installation, upgrade, same-schema rollback and reinstall from local npm archives. | Schema-changing upgrades, login startup, ARM, macOS and Windows. |
| T17 | [Benchmarks](validation.md) cover FTS, process startup, delivery, [100,000-vector hybrid search](validation.md#hybrid-search-with-100000-vectors) and context. [Idle sampling](idle.md) reports service and server resource use. | Production distributions, constrained VPS hardware, WAN and a large learned embedding model. |

## Reproduce the core build

Use a separate Linux x64 checkout. The clean test installs the pinned Node and pnpm versions in temporary storage, verifies the frozen lockfile, builds the server and panel, runs automated tests and installs the resulting local npm archive. No package is published. For the optional native systemd validation, set `MEMROVA_SYSTEMD_ANALYZE=1` on a Linux host with Bubblewrap and systemd-analyze.

```sh
sh tests/check-clean.sh
pnpm install --frozen-lockfile
pnpm check
npm run check:install
pnpm test:browser
pnpm benchmark
```

The [CI workflow](https://github.com/Gazyava-Technologies-LTD/memrova/actions/workflows/ci.yml) runs the build and local archive installation independently on Linux x64 and ARM64, Windows x64, and both Intel and Apple silicon macOS. Ubuntu 24.04 x64 also runs Chromium, Firefox, WebKit and the offline container check. Each run records the architecture and archive checksum. A passing package check covers the local CLI and synthetic database lifecycle. The user manager test runs separately in a disposable Linux environment.

[Validation commands](validation.md) document Chromium, GNOME Secret Service and the isolated container check. Native application checks require the separate version-pinned harnesses documented above. Running the hosted cross-platform workflow and publishing packages are separate operations.
