# Development alpha acceptance report

See the [T01–T17 rerun](acceptance-recheck.md) for the latest live model results, operating systems and measured limits. The [first live run](validation-2026-12-29.md) and the historical table below predate that rerun.

The development alpha has no published release or paid service requirement. All measured scenarios used synthetic data. The [acceptance plan](testing.md) remains the reference for outstanding tests.

## Telegram relay and demo follow-up

With Node 24.22.3 and pnpm 11.25.0, `pnpm check` passed on Linux x64 under WSL2 (357 passed, 3 skipped) and Windows x64 (332 passed, 28 skipped). The local package and SDK example passed on Linux. No additional live model calls were made.

- **T12 remains partial.** Six Chromium suites passed on Windows. The separate `pnpm demo` preview served sample data on loopback. English and Russian source navigation worked without a Memrova backend. Browser checks observed no external traffic or API requests. A physical phone and other engines remain open.
- **T13 remains partial.** The [relay](telegram-relay.md) was exercised with a simulated Telegram API and an actual Unix socket. The deployed server accepted a local socket check with the relay stopped. The server retained its private listener and both schema 4 databases. Live owner delivery and a real Telegram WebView remain open.
- **T16 remains partial.** The bilingual setup commands match. A fresh synthetic home completed owner creation and panel startup. The archive includes a blank credential template. Platform and real login activation gaps in the rerun still apply.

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
pnpm test:browser
pnpm benchmark
```

[Validation commands](validation.md) document Chromium, GNOME Secret Service and the isolated container check. Native application checks require the separate version-pinned harnesses documented above. Running the hosted cross-platform workflow and publishing packages are separate operations.
