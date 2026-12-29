# Reproduction guide

See the [acceptance rerun](acceptance-recheck.md) for updated Linux, Windows, browser, multi-source and live transfer measurements. The earlier measurements below describe different builds and hosts.

Use the pinned Node and pnpm versions. All tests must use synthetic inputs and dedicated homes. A passing test here does not certify external clients, operating systems or a release.

| Command from the repository root | Scope |
| --- | --- |
| `sh tests/check-clean.sh` | Linux x64 toolchain, frozen install, build, tests, local npm package and isolated CLI |
| `pnpm check` | Strict types, CLI, Vitest and web production build |
| `node tests/web-auth.mjs` | Live HTTP, single-use tickets, browser cookie attributes, CSRF and logout |
| `pnpm --filter @memrova/web test` | Playwright with Chromium at 1440, 768 and 360 px. Use CHROMIUM_PATH to select the binary |
| `sh tests/devices-linux.sh` | Two device CLIs with a fresh D-Bus, GNOME Secret Service, Python pexpect, foreground daemons and server |
| `pnpm benchmark` | One million synthetic archive messages and process startup, 10 warmups and 100 timed samples |
| `pnpm exec vitest run tests/memory-search.test.ts --silent=false` | Versioned bilingual in-domain concept vocabulary versus FTS, 50 labeled queries |
| `docker build -t memrova-local:alpha -f docker/Dockerfile .` | Local server image |
| `docker run --rm --network none -i --entrypoint node memrova-local:alpha --input-type=module < tests/container.mjs` | Isolated container SQLite, web panel, authentication, project catalogue and encrypted online backup |

For a registry behind a trusted private CA, add `--secret id=registry_ca,src=/path/to/trusted-public-ca-bundle.crt` to the BuildKit build. The optional certificate bundle is mounted during dependency installation. Use a PEM file containing public certificates only.

For the Compose recipe, place a trusted certificate and private key readable by the node user at docker/tls/cert.pem and docker/tls/key.pem. From the repository root run `docker compose -f docker/compose.yaml run --rm memrova server setup` then `docker compose -f docker/compose.yaml up`. The host port is loopback-only by default. No certificate trust bypass is supported.

See [local history checks](harness-checks.md) and [registration probes](registration.md). Actual authenticated agent sessions and a clean VPS are required by [T03](testing.md). The two process test enters a structured checkpoint through stdin and reads it through the device CLI. It cannot certify automated client behavior.

## Initial Linux x64 measurements

Intel Xeon Platinum 8573C, Node 24.22.3, SQLite 3.54.1. Short synthetic messages contain a fixed bilingual prefix and one of 10,000 identifiers. The initial local run wrote 1,000,000 in 6.60 seconds. Database size after checkpoint was 236,417,024 bytes. Search returns 20 of 100 exact hits. Initial cold FTS query 2.49 ms, p95 1.43 ms. CLI status including process startup and message counts was 252.82 ms cold and 381.83 ms p95. This profile does not model variable length production chats, network RTT, an idle period or constrained VPS hardware.

The live device check also needs the Linux Secret Service libraries. The test creates a temporary GNOME Keyring and per-run bus with a fresh HOME, then prompts through pseudo-terminals. No keyring from an existing session should be used. The local packaging check is `npm run check:pack` after the build. It checks the archive allowlist, detects stale frontend bundles and prints the SHA-256 digest. The executable SDK entry in the local tarball is `memrova/sdk`.

## Recovery regressions and repeat measurements

`pnpm exec vitest run tests/sync-recovery.test.ts tests/transfer.test.ts tests/backup.test.ts` covers two file-backed devices, simulated SQLite capacity exhaustion using a page limit, lost acknowledgements, matching and inconsistent replays, a conflicting offline revision, recovery with a newer deletion journal and HTTP failure while the mirror is unavailable. The capacity tests use an in-process transport. The transfer test uses loopback HTTP. No production service or actual disk was filled.

`pnpm exec vitest run tests/history*.test.ts tests/local-privacy.test.ts` checks excluded markers and a replay interrupted after its first batch. Local Only checks instrument the Node process. Independent packet capture and a moved incomplete line before its native ID becomes available remain untested.

With the Docker build running, a repeat status measurement reached 631.55 ms p95. Status now counts the primary message table and probes FTS separately. On the same Linux host after the change the cold and p95 measurements were 7.81 and 6.60 ms for FTS, 473.31 and 347.82 ms for CLI status. The 10 warmup calls took 34.24 and 5905.10 ms in total respectively. This is a shared machine with variable load. These measurements cover two of the T17 objectives.

## Exact claims with multiple sources

Run `pnpm exec vitest run tests/consolidation.test.ts tests/transfer.test.ts`. On creation, plain, unlocked, unpinned facts and decisions with identical content, scope, trust class and compatible evidence branches share a revision chain. Only inferred and unverified claims participate. The direct create receipt can include `canonical_id`. Read the synchronized head before editing a queued claim. Protocol 1 push receipts retain their original shape. Identical citations add no revision. The evidence limit is 64.

A deletion preview covers all affected IDs. Confirmation requires an unchanged stream boundary. The result separates deleted IDs from `rebuilt` IDs. Rebuilding requires an unchanged, unambiguous user message with the same branch and the complete verbatim body. It grants no additional trust. The old revision chain and its index are purged, a new revision starts without a parent, and a new stream epoch forces caches to discard their old projections before reconciliation. This can cause a full stream download. Uncertain derivatives are removed. A snapshot lacking the independent source cannot recreate it from a deletion journal.

## Event-driven synchronization

Run `MEMROVA_BENCHMARK=1 sh tests/devices-linux.sh` after building. The writer schedules a sync for new filtered transcript messages and queued IPC writes. The receiver listens for the exact project's SSE change notifications. Each notification only schedules a pull. The daemon polls every 1.5 seconds while disconnected. After a complete server greeting it runs a safety check every 10 seconds. It reconciles immediately on connection and loss, coalesces pending wakes, honors Retry-After and stops the sync loop on permanent failure. Local Only does not open this stream.

On the same Linux x64 host with two CLI daemons, GNOME Secret Service 48 and loopback HTTP, all 111 records were present on both clients and the server. Measurements use a cold request, ten warmups and 100 timed samples. Database observation is sampled about every 20 ms. Stage percentiles are independent.

| Measurement | Cold ms | 10 warmups total ms | p95 ms |
| --- | ---: | ---: | ---: |
| HTTP health | 19.30 | 19.73 | 2.52 |
| Append to local cache | 123.88 | 1214.72 | 143.66 |
| Local cache to server | 0.03 | 120.44 | 21.45 |
| Server to second cache | 20.39 | 215.28 | 22.09 |
| End to end | 144.30 | 1550.43 | 168.11 |
| Hybrid search over IPC | 7.65 | 168.47 | 14.73 |
| Context over IPC | 11.19 | 109.64 | 19.82 |

The highest observed delivery time was 244.03 ms. This small project used a synthetic Claude Code transcript and one portable decision. These figures do not predict WAN latency. Run `pnpm exec vitest run tests/daemon-events.test.ts` for revocation, retries, split frames, interrupted streams and fallback behavior.

## Linux repeat on the integrated alpha

A second development host reported AMD EPYC 9V45, Linux x64, a four-core CPU quota and 16 GiB memory limit. With Node 24.22.3 and SQLite 3.54.1, `pnpm benchmark` inserted 1,000,000 short synthetic messages in 4,128.721 ms. The database occupied 236,417,024 bytes. FTS returned 20 matching records per probe. Cold, total time for 10 warmups and p95 of 100 timed calls were 0.725, 2.660 and 0.232 ms for FTS. CLI status on the same database measured 62.986, 526.533 and 57.787 ms respectively. The CLI test uses built JavaScript with process startup. This hardware and corpus differ from the target VPS and normal conversations. See [the idle experiment](idle.md) for a separate process measurement.

### Delivery with a slower idle poll

After changing the idle poll and removing writes for completed, unchanged transcripts, the same loopback command and fixtures on the EPYC 9V45 host returned all 111 records on each peer. There were 100 timed samples per stage, no timeouts and a maximum end-to-end delay of 260.65 ms.

| Measurement | Cold ms | 10 warmups total ms | p95 ms |
| --- | ---: | ---: | ---: |
| HTTP health | 12.70 | 14.93 | 0.78 |
| Append to local cache | 123.36 | 1176.43 | 128.24 |
| Local cache to server | 0.02 | 41.12 | 21.05 |
| Server to second cache | 19.41 | 122.31 | 20.68 |
| End to end | 142.79 | 1339.87 | 150.84 |
| Hybrid search over IPC | 7.79 | 69.94 | 12.85 |
| Context over IPC | 9.34 | 87.73 | 12.93 |

The fast path depends on the collector or IPC waking the writer and the receiver getting a server event. If a proxy buffers frames or a change is missed on an open connection, delivery can take the full safety interval. This test covers a working event stream.

### Mixed message lengths at one million rows

Use `MEMROVA_MIXED=1 taskset --cpu-list 0,1 pnpm benchmark` on a Linux host with those logical CPUs available. The process and its CLI subprocesses ran on two logical CPUs with the same four-core host quota and 16 GiB shared memory limit. The machine was also running development checks. This controls CPU affinity only. The local Docker daemon did not provide CPU or memory quota enforcement.

The deterministic mixed-v1 corpus cycles through English and Russian sentences with path names, numbered batches and error identifiers. Of the 1,000,000 messages, 60% have one sentence, 30% seven, 9% twenty-two and 1% ninety, plus the identifiers. UTF-8 lengths were 106 to 9,081 bytes, mean 591.82. The database with the FTS projection occupied 1,799,237,632 bytes after checkpoint. Insertion and checkpoint took 19,769.926 ms. This measurement exposed the old 128 MiB snapshot limit. File-based backup and restore now handle this corpus.

| Operation | Cold ms | 10 warmups total ms | p95 of 100 ms |
| --- | ---: | ---: | ---: |
| Error identifier, 100 matches | 3.057 | 2.319 | 0.359 |
| Batch identifier, 10,000 matches | 24.637 | 199.979 | 24.650 |
| CLI status | 71.002 | 548.443 | 61.897 |

All searches returned 20 matching messages. Every CLI process saw the expected row count. The short-v1 control with unrestricted host affinity had 38 to 41 bytes per message, p95 FTS 0.286 ms and CLI status 76.481 ms. Both commands exited successfully. These tests exercise the message and FTS tables only. They do not measure an equivalently sized revision history, semantic index or service on a memory-limited VPS.

### Large snapshot recovery

After building, use a private temporary volume with at least 12 GiB free for this opt-in test. It populates the mixed-v1 fixture, creates and verifies a v1 snapshot, produces the independent deletion journal and restores into a fresh directory. It checks the recovered row count and a matching full-text query. The 256 MiB option limits JavaScript old space, not process RSS or operating system caches.

```sh
MEMROVA_SNAPSHOT=1 MEMROVA_MIXED=1 taskset --cpu-list 0,1 node --max-old-space-size=256 tests/scale.mjs
```

On the same Linux x64 host the 1,799,237,632-byte message database produced a 1,789,825,507-byte archive including the global database. Creation through successful verification took 35.40 s. Restoration took 40.39 s. The independent journal operation is outside both intervals. Peak parent RSS during the whole benchmark was 211,604 KiB. All 1,000,000 messages survived and 20 exact results were returned for E9999.

A separate `node tests/large-backup.mjs` run verified and restored an online 606,003,681-byte snapshot of a different 34,500-row synthetic corpus. A changed final byte blocked publication of the restore directory. An isolated Moto 5.1.12 emulator transferred a 299,176,567-byte snapshot in both directions, including duplicate handling and a corrupted-object rejection. See [the operating limits](operations.md#snapshot-compatibility-and-resource-use).

## Hybrid search with 100,000 vectors

Build the candidate, then run the test with two permitted logical CPUs on Linux. For a control, copy the same test file into a built checkout of `59e2ac1` and use the same command with `timeout 40s` and a temporary directory. A timeout can leave the synthetic database in the chosen temporary directory.

```sh
pnpm build
taskset --cpu-list 0,1 node tests/vector-scale.mjs
```

This is a local read benchmark. It populates the query tables, FTS triggers and vector store directly. Each of 100,000 decisions cites a distinct message revision. The first 10,000 sorted decisions are on another branch. The next 1,000 cite messages on that other branch. Both sets must stay out of the results. The test alternates groups of eight Russian queries with eight bilingual queries to exercise vector matches alone and fused FTS/vector results. Each query computes a new local embedding, checks sources and scope, and must return the five expected in-scope matches. Retrieval uses the offline 75-dimensional dictionary encoder `memrova-ru-en-concepts-v1`. This workload measures neither a general multilingual model nor sync throughput.

On Linux x64 6.18.64, AMD EPYC 9V45, Node 24.22.3, SQLite 3.54.1 and sqlite-vec v0.1.9, the data file measured 168,054,784 bytes, including 30,000,000 bytes of vector payload. Decision bodies averaged 140.622 bytes. Local calls have no network round trip. OS caches were left intact.

The control completed setup in 5.82 seconds but did not return its first query within the remaining time of the 40-second process limit (exit 124). SQLite selected the source primary key using only the stream prefix inside a correlated lookup and read revision JSON before vector scoring. The updated plan looks up evidence through `sync_references(stream,entity_id)` and joins compatible vectors in the active stream before reading revision JSON. All visibility and evidence predicates run before the result limit.

| First query | 10 warmups total | Timed samples | p50 | p95 | Maximum |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 106.508 ms | 1,371.910 ms | 100 | 115.069 ms | 184.509 ms | 308.131 ms |

All 111 calls completed and the timed p95 met the 500 ms target (exit 0). The setup used 5.93 seconds. The 1 vCPU / 512 MiB and 2 vCPU / 2 GiB VPS profiles remain untested. CPU affinity alone cannot establish those memory and storage limits.

A separate `taskset --cpu-list 0` run on the same host also completed with exit 0. First query 113.623 ms, 10 warmups 1,437.589 ms, p50 152.100 ms, p95 219.920 ms, maximum 282.369 ms over 100 samples.

## OpenCode reconciliation and daemon responsiveness

Build with the pinned tools. Choose permitted logical CPUs on Linux x64. To reproduce the control, copy the same test into a built checkout of `1faec70`.

```sh
pnpm build
taskset --cpu-list 0,1 node tests/opencode-scale.mjs
taskset --cpu-list 0 node tests/opencode-scale.mjs
```

The test seeds one synthetic OpenCode 2.6.7 SQLite session and 100,000 matching entries in the import ledger. One more prompt is missing from the ledger. A separate Local Only daemon reopens the profile and reconciles the entire authorized interval. From socket creation the test requests collector status over Unix IPC with a 12 ms pause after each response or timeout. Once the daemon reports the missing prompt, the test appends another through WAL. It checks both texts in the cache and an empty outbox. The two discovery times include the polling delay.

The test reports time from launch to socket creation separately from the first request. For latency it excludes that request and ten warmups, then counts only responses with the `scanning` state. The warmup column sums those ten request durations. This regression test requires at least 100 timed samples, zero 5 s timeouts and a status p95 below 500 ms. The control never answered during its initial pass, so it has no warmup or p95. All times are in milliseconds.

| Build and CPU affinity | Socket | First request | Warmup | Timed samples | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `1faec70`, 0 and 1 | 133.47 | Timeout | N/A | 0 | N/A | N/A |
| `8e093a7`, 0 and 1 | 559.41 | 61.05 | 27.20 | 225 | 5.14 | 97.70 |
| `8e093a7`, 0 | 176.95 | 79.14 | 64.69 | 235 | 10.15 | 84.30 |

| Build and CPU affinity | Initial pass | Next WAL message | Total replies | Timeouts | Exit code |
| --- | ---: | ---: | ---: | ---: | ---: |
| `1faec70`, 0 and 1 | 7190.91 | 120.10 | 7 | 1 | 1 |
| `8e093a7`, 0 and 1 | 3689.98 | 103.65 | 244 | 0 | 0 |
| `8e093a7`, 0 | 4268.90 | 28.01 | 248 | 0 | 0 |

Linux 6.18.64 x64, AMD EPYC 9V45, Node 24.22.3, SQLite 3.54.1. Socket creation is a single observation per run on a shared host. The control failed the timeout assertion. Both batched runs passed. Each batch commits before returning control to the event loop. The per-connection SQL statement cache reuses plans and evaluates visibility on every read. These numbers cover local reconciliation with short prompts and a prefilled ledger. Initial bulk indexing, concurrent collectors, sustained write traffic and constrained VPS resources require separate measurements.
