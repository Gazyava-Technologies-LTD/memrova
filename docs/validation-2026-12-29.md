# Acceptance evidence for 2026-12-29

This report preserves the first run. See the [subsequent rerun](acceptance-recheck.md) for the bidirectional handoff, search, portable attachments and idle measurements.

Memrova 0.1.0-alpha.0 remains an unpublished development alpha. The code used here ends at `f2a9276`. The two earlier benchmark runs and the first live trials used earlier states in this series. The release acceptance checklist remains open. All data was synthetic.

## Live client evidence

Two WSL2 Linux users on **one Windows computer** had separate Git checkouts, user profiles, OS keyrings, device grants and database homes. The remote service was the only shared writer. Both daemons used paired mode and automatic checkpoint capture. The check used Claude Code 2.1.358 with Sonnet and Codex CLI 0.172.0-alpha.2 with GPT-6.2 Sol, medium effort, through subscription logins. These results do not establish portability across two physical client computers.

| Path | Observed behavior | Boundary |
| --- | --- | --- |
| Claude Code to Codex | The original collector stopped at a new diagnostic. After the parser fix it followed 25 visible messages and enqueued one recovery record. Codex identified the format, reason for rejecting buffering and the prior result. | The original CLI installation lacked its code-mode host. The last part of the quoted answer was truncated. |
| Repeat from a new branch | With a complete CLI installation and revised quotes, the daemon accepted 21 visible messages. The latest recovery referenced 19 sources. In response to only `продолжай`, Codex reported the missing file, identified Memrova, reproduced a failing import and proposed the outstanding empty-input check. Git remained unchanged. | Approval was unavailable for two MCP calls. The reply omitted the dialogue marker and the previous check count. Neither forward trial met every criterion in one session. |
| Codex to Claude Code, custom execution | The CLI executed a check successfully. Its transcript contained commentary, a custom tool call and a separate command event with a different ID. | History was indexed. No automatic checkpoint was issued for that event chain. |
| Codex to Claude Code, one text response | A fresh Codex turn produced a two-source checkpoint after the developer inventory fix. Claude Code received only `продолжай`. Its answer cited the exact recovery ID from Inspector and a marker absent from Git, identified the decision, rejected alternative, prior reported result, next step and missing file before any edits. An independent run confirmed the prior result. | The original source search required separate approval. The hook reached `sent`. No client acknowledgement was recorded. The result is specific to this supported turn. |

Real Git fast-forwards supplied each missing file. The same-task lookup then cleared the dirty-file warning and both tests passed in each checkout. The previous checkpoint can still report an unconfirmed HEAD after the new commit. When both agents have created recovery records on a branch, the unqualified context can ask which one to resume. No manual handoff was saved.

Only the second client's test connection was interrupted. It held two pending changes. After reconnect, both independent writes appeared once, the losing variant was retained and one conflict was open. Owner resolution produced revision four. Two separate three-way comparisons returned clean, unchanged on repeat, with zero pending, rejected and unresolved operations. The first pair covered 41 revisions. A further pair after the live trials covered 95 revisions. The server state remained identical across a service restart. Individual device reports, deployment details and transcripts stay private.

## Reproduction and limits

- Linux x64, Ubuntu 24.04 on WSL2, Node 24.22.3, pnpm 11.25.0, SQLite 3.54.1, FTS5, sqlite-vec 0.1.9, schema 4. `sh tests/check-clean.sh` exited 0 with 303 passes, 3 platform skips, the crash tests, SDK example, pack check, local install and three databases. The pinned native transfer test also exited 0. Its local provider tests transport only.
- Windows 10 x64, pinned Node and pnpm. The repository typecheck and build succeeded. The parallel suite hit filesystem timeouts. All other applicable tests passed in a serial SSD run (282 passes, 23 platform skips) and the transfer fixture passed separately on NTFS with sufficient free space (one pass). The original 20-second limit was retained. A low-space system volume triggered the indexing reserve and the USB volume timed out. Native startup hooks remain unverified.

- Docker Engine 29.1.3, Compose 2.40.3 and Buildx 0.30.1 in a dedicated local environment. Compose validation, image build and `tests/container.mjs` with networking disabled passed. No persistent Docker service is needed. The Linux lifecycle test upgraded from `88e1541` to `73cd6ca`, rolled back and reinstalled. Schema 5 was refused without modifying its bytes.
- Chromium 156.0.8078.4 with Playwright 1.57.0 on Windows. The five browser scripts passed, including branch filtering, evidence navigation, isolated preferences, device requests, storage, both languages, themes and tested widths from 320 to 1440 pixels. Native mobile installation, exhaustive accessibility review and other browser engines remain open.
- OpenCode 1.19.6 and 2.6.7 passed registration, export deduplication and their respective native live and context tests. Gemini CLI 0.74.1 passed registration, startup, resume, replay and private-source exclusion. These used isolated local providers. Antigravity 1.6.4 reached its authentication boundary and passed MCP registration only. No live Cursor, external S3 or live Telegram claim is made.
- `tests/local-only-linux.sh` traced 52 commands including nine daemons, only AF_UNIX and no nonlocal socket calls. A 606,003,681-byte local snapshot of 34,500 rows was verified, restored and rejected after corruption. Two builds read each other's v1 archives and deletion journals. The large fixture needed additional scratch space and was rerun on a larger tmpfs. Backup locality, media loss and host compromise remain operational risks.

## Measurements

Heavy tests ran locally on an i7-9700K using memory-backed storage. The million-message test used two logical CPUs. These numbers do not estimate WAN latency or the capacity of a small hosted service. All p95 rows used at least 100 timed replies after a separate warmup.

| Workload | Result |
| --- | --- |
| `MEMROVA_MIXED=1 taskset -c 0,1 node tests/scale.mjs` | 1,000,000 messages, mean 591.82 bytes. Database 1,799,237,632 bytes. FTS p95 0.486 ms, batch 32.824 ms. |
| `node tests/vector-scale.mjs` | 100,000 75-dimensional local vectors. Hybrid p95 298.567 ms. |
| Disposable two-device benchmark | p95 124.771 ms end to end on loopback, 12.694 ms local context and 10.214 ms small hybrid search. |
| Installed CLI status | First 61.63 ms, 10 warmups, 100 measurements, p95 69.23 ms. |
| `node tests/opencode-scale.mjs` | 100,000 known rows, 9.87 s sweep. During the sweep 547 timed status requests, p95 8.34 ms, no failures. |
| [Five simultaneous sources](multi-source-scale.md) | The initial run timed out on 3 context requests and 2 status requests. After bounded Gemini replay, 17,483 messages in 24.34 s, 162/162 replies with p95 235.89 ms. The final short repeat returned 165/165 with p95 214.97 ms and zero additions or updates after restart. |
| 600-second idle | TLS fixture mean RSS of server 90.36 MiB, A 98.91 MiB and B 97.64 MiB. CPU 0.132%, 0.175% and 0.112% of one core. Five-source daemon mean RSS 169.05 MiB and CPU 5.29% of one core. The five-source idle targets failed. |

The full T03 and T17 gates remain open. No live-model quality score follows from the search timings. A labelled retrieval set, the smallest resource profile, separate physical client computers and complete platform coverage still need verification.
