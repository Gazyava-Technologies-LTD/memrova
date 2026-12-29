# Acceptance rerun on 2026-12-29

Memrova 0.1.0-alpha.0 is an unpublished development alpha. This follow-up covers changes from `7711624` through `6f551f3`. See the [original measurements](validation-2026-12-29.md) and [acceptance criteria](testing.md). The tasks, archives and user profiles were synthetic. The clients in the live test used actual subscriptions and a remote server. All stress, fault and recovery work ran locally.

## Live task transfer

Claude Code 2.1.358 and Codex CLI 0.172.0-alpha.2 ran as two separate Linux users on one WSL2 computer. Each had a separate checkout, profile, keyring and Memrova home. The checkouts shared a remote and branch. A collector saved each checkpoint automatically. A trusted SessionStart hook supplied context. Each new receiver got just `продолжай`. Nobody pasted a summary or moved a checkpoint by hand.

- **Claude Code to Codex.** Codex recovered the JSONL export goal, why buffering was rejected, the earlier two passing tests, the pending empty-project check and the original source. It identified the missing uncommitted implementation before editing. The tests failed locally on the missing module. After transferring the original through Git, both passed.
- **Codex to Claude Code.** A code-mode tool turn produced four source references. In the first pair the runner had reported one test file. An independent run checked two individual tests. In a repeat, the receiver attempted to recreate a missing file before warning. Filesystem permissions blocked the write. The hook now tells the receiver to warn first and wait for the original. In a new pair after this change Claude's first response asked for that file. There was no attempted write. It recovered streaming JSONL parsing, the rejected whole-array approach, two passing tests, the malformed-last-line check and the correct source IDs. The independent missing-module and post-transfer checks matched.
- **Task selection.** With two current-branch candidates a new Claude session asked which task to resume. The packet contained two choices. An additional older branch mentioned by the client was absent from the packet. Native client memory can influence replies independently.
- **Delivery boundary.** Inspector recorded `sent`. Neither client acknowledged consumption. A separate MCP source lookup required approval and was unavailable. The live answers matched source IDs and synthetic markers absent from Git. File warnings cleared after transfer. A changed HEAD still requires independent confirmation. Model behavior can vary. Keep write permissions limited until reviewing the packet.
- **Reconciliation.** One connection was interrupted while two clients made independent and conflicting edits. Both alternatives survived exactly once. After owner resolution all three reports matched on 236 revisions, 230 heads and 168 links. Two historical conflicts, zero unresolved, pending or rejected items. Repeating sync left the complete state unchanged.

These trials exercised the adapter and hook fixes during development. Subsequent collector, storage and packaging changes were checked with the native clients on synthetic transport, regression tests and installed packages. A second pair of physical client machines, unrestricted formats and general autonomous editing remain unverified.

## Matrix

| ID | Result within the stated scope | Evidence and limits |
|---|---|---|
| T01 | Passed | Repeated registration, write failure, manual changes, revocation and uninstall preserved unrelated settings and local queues. |
| T02 | Passed | WAL reads, old exports, truncation, rotation, partial lines and repeated ingestion. The OpenCode watcher now detects a commit published after the last file event. Interrupted cache setup is recovered. |
| T03 | Passed in the two-profile deployment | Both live directions, Git transfer, offline edits and repeat comparison above. See [turn limits](codex-recovery.md). |
| T04 | Passed | Live ambiguous-task choice plus [native client checks](registration.md#native-client-transport-check) for forks, linked worktrees, detached HEAD, explicit package scope and branch changes. |
| T05 | Passed | Crash recovery at commit, reply and pull boundaries preserved acknowledged operations. |
| T06 | Passed | Offline queues, stale cursors, disk failure and conflict resolution. Storage faults were injected locally. |
| T07 | Passed | Re-import and recovery retained deletion barriers. A trustworthy current journal is required. |
| T08 | Passed on Linux | 52 traced commands including nine daemons used only AF_UNIX in Local Only mode. Secret, private, paused and attachment fixtures stayed excluded. This does not constrain network access by external clients. |
| T09 | Passed | Quoted instructions remained evidence, lock rules held, revoked device access failed. A local copy can outlive revocation. |
| T10 | Passed in isolated storage | Three live WAL snapshots, concurrent writes, fresh restore, transfer and rollback including a destination-only revision. A 606,003,681-byte snapshot of 34,500 rows took 23.258 s and rejected tampering. Physical host-loss recovery and external S3 remain open. |
| T11 | Passed for allowed text | [Portable v2](portable-attachments.md) round-tripped approved text, revision links and deletion barriers. Negative tests covered non-consent and invalid inputs. Binary files and automatic attachment sync are unsupported. Portable exports are plaintext. |
| T12 | Partial | Five Chromium suites, two languages, focus, contrast, cited-source navigation, offline shell and cache checks. Physical phone, installed PWA, additional engines and exhaustive accessibility review remain open. |
| T13 | Partial | Password, one-use links and signed Mini App fixtures, wrong owner, replay, expiry and recovery without a bot. Live Telegram transport was unavailable. |
| T14 | Passed on labelled corpus | [61 RU/EN queries](retrieval-quality.md), constrained context and repeated consolidation. Hybrid Hit@5 and Recall@5 reached 94.34%, MRR@5 0.7327, zero closed results or broken citations. Four of eight unanswerable queries still produced candidates. |
| T15 | Passed on controlled adapters | Concurrent reservations, cancellation, timeout, exhaustion and absent credentials. No paid provider used. |
| T16 | Partial | Linux and Windows x64 package lifecycle and offline container passed. Real login activation, macOS, ARM and native Windows daemon transport remain open. |
| T17 | Local targets passed, wider profile partial | See the measurements below. Hard minimal hardware limits, client-side vector computation on that hardware and WAN latency remain open. |

## Rerun conditions

- Linux x64, Ubuntu 24.04.5, WSL2 kernel 6.18.58.1, Intel Core i7-9700K. Node 24.22.3, pnpm 11.25.0, SQLite 3.54.1 with FTS5, sqlite-vec 0.1.9. `sh tests/check-clean.sh` exited 0 with 351 passed and three skipped. It includes a fresh package install, crash recovery and SDK example.
- Windows x64 build 19045, same Node and pnpm. `pnpm check` exited 0 with 331 passed and 23 skipped. Windows runs test files sequentially. The temporary root used an SSD with a separate NTFS transfer volume selected by `MEMROVA_TRANSFER_TMP` for free-space checks. Package install, upgrade, rollback, reinstall and removal preserved the database. `pnpm test:browser` exited 0 with Playwright 1.57.0 and Chromium 156.0.8078.4. Panel widths 360–1440 px, site widths 320–1440 px.
- `LIFECYCLE_COLLECTORS=1 sh tests/lifecycle-linux.sh 7711624 6f551f3` exited 0 on tmpfs with Secret Service. An earlier disk run timed out during baseline import. A disk repeat using cached dependencies passed with unchanged deadlines. Uninstall preserved four profile databases byte for byte. Reinstall resumed four collectors and retained 13 single-revision messages. Global schema 5 is rejected. Only explicitly opted-in project databases use schema 5. The remote upgrade preserved both schema 4 databases and the complete server state.
- Local Docker 29.1.3, Compose 2.40.3 and Buildx 0.30.1. The vfs build exhausted a 5 GiB scratch volume. With 7 GiB the same image built and `tests/container.mjs` passed twice with networking disabled. No container ran on the remote server.
- See [native client setup](registration.md), [compatibility](harness-checks.md), [Local Only checks](sources.md) and [upgrade rehearsal](lifecycle.md). Each successful rerun above returned exit code 0. Skipped tests are excluded from pass counts.

## T17 measurements

Linux tmpfs. The FTS and vector commands used two logical CPUs. Other tests used normal WSL scheduling. Times in milliseconds include a separate first call, ten warmup calls reported as a sum, then 100 measured calls. Delivery and network times are from two clients on local TLS. Component percentiles cannot be added.

| Operation | First | Warmup sum | p95 |
|---|---:|---:|---:|
| FTS, 1,000,000 messages | 1.248 | 5.581 | 0.853 |
| Batch FTS | 35.535 | 351.297 | 36.676 |
| Hybrid, 100,000 vectors including query | 184.938 | 2300.883 | 305.608 |
| Prepared context | 10.238 | 102.654 | 11.617 |
| Installed CLI status on small databases | 62.629 | 591.407 | 61.382 |
| Local HTTP round trip | 17.017 | 18.587 | 0.932 |
| Collection | 122.351 | 1221.845 | 124.237 |
| Local to server | 0.022 | 20.989 | 20.752 |
| Server to second client | 0.013 | 0.272 | 0.199 |
| End-to-end availability | 122.386 | 1243.106 | 125.518 |

The mixed corpus spans 106–9,081 UTF-8 bytes per message, mean 591.82, database 1,799,237,632 bytes. The local `memrova-ru-en-concepts-v1` index used 75 dimensions, 30,000,000 vector bytes and a 168,054,784-byte database. A separate one-core probe with 320 MiB V8 old space reported FTS 0.539 ms and hybrid 363.425 ms p95. Observed peak RSS was 91,744 KiB. A 512 MiB data-segment limit prevented V8 initialization. The heap probe cannot establish the 512 MiB whole-machine target.

The [five-profile benchmark](multi-source-scale.md) collected 17,483 messages in 21.96 s. All 346 timed context calls succeeded, p95 127.18 ms, maximum 680.72 ms. Restart added and updated zero messages. OpenCode reconciliation with 100,000 known rows took 15.78 s, with 832 timed IPC samples at p95 13.14 ms and zero failures.

| 600 seconds idle, 601 samples | Mean RSS, KiB | Max sampled RSS, KiB | Mean CPU, one core |
|---|---:|---:|---:|
| Five-profile daemon | 88,813.44 | 94,584 | 0.49% |
| TLS client A | 88,673.4 | 90,680 | 0.160% |
| TLS client B | 87,236.0 | 88,316 | 0.097% |
| TLS server | 84,499.3 | 96,524 | 0.133% |

The previous five-profile mean was 169.05 MiB and 5.29% CPU. The current idle gate uses the mean. The daemon lifetime high-water mark was 102,908 KiB, including collection. The test does not enforce a 100 MB peak limit.

```sh
MEMROVA_MIXED=1 taskset -c 0,1 node tests/scale.mjs
taskset -c 0,1 node tests/vector-scale.mjs
node tests/opencode-scale.mjs
node tests/multi-source-scale.mjs --rows 4000 --idle-seconds 600
MEMROVA_BENCHMARK=1 sh tests/devices-linux.sh
MEMROVA_IDLE=1 sh tests/devices-linux.sh
node tests/large-backup.mjs
```

For the installed CLI sample, create two empty projects using the installed package and time separate `memrova status --json` processes against the same home. Exclude installation. For the one-core probes use `taskset -c 1 node --max-old-space-size=320` with the respective scale scripts. The [reproduction guide](validation.md) describes the workloads.
