# Concurrent Local Only collection benchmark

Run the benchmark from the checkout root on Linux with the pinned Node version, a built CLI, Git and procfs available. Use a short `TMPDIR` on a local Linux filesystem so the daemon socket fits within the POSIX path limit.

```sh
pnpm build
node tests/multi-source-scale.mjs
node tests/multi-source-scale.mjs --rows 4000 --idle-seconds 600
```

The runner starts one real foreground `memrova daemon --local --sources` process against a disposable home and five authorized synthetic profiles. It first captures one Codex calibration message and saves a source-linked checkpoint through local IPC so the context requests return a useful packet. It then publishes two Gemini CLI 0.74.1 JSONL files and the first OpenCode 2.6.7 batch in quick succession. Each Gemini file contains 4,000 retained rows, 32 discarded drafts, a rewind and one replacement. OpenCode starts with 8,000 rows and receives 120 additional four-row WAL commits at 180 ms intervals. A 1,000-row Claude Code transcript first appears 2.5 seconds after the workload starts. The JSON report records observed publication timing, input and database byte sizes, Linux, CPU, Node and SQLite versions.

The report separates daemon launch, the first useful context call, ten warmup calls, and requests made during collection. Load begins at input publication and ends when the final writer has committed and all expected additions are observed in the daemon's collector status. Status observations are at least 250 ms apart. They measure observed completion, including polling delay. The context metric includes the local socket round trip and packet preparation. The runner reports reply p95 only with at least 100 successful requests. It counts and reports request timeouts and failures separately and returns nonzero on any failure, timeout, incomplete collection or insufficient samples. The synthetic workload has no model or network latency.

Load and idle resource samples come from `/proc` for the daemon process. CPU percentages use one logical core as 100% and include separately reported CPU time from reaped children. RSS is sampled for the daemon, with the process high-water mark shown separately. Idle uses periodic resource reads without context polling. The 45-second default bounds the normal run to roughly one to three minutes. Use `--idle-seconds 600` for the [T17 ten-minute idle method](testing.md). Use `--rows` between 1,000 and 8,000 to change the size of each Gemini fixture. The OpenCode initial batch uses twice that size and Claude Code uses one quarter, rounded up.

The runner checks that Gemini's discarded drafts never reach FTS, that both replacements and the final Claude Code and OpenCode messages are searchable, that each profile contributes the expected number of messages with one revision each, and that Local Only leaves the outbox empty. It compares a digest of IDs and payloads before and after unchanged polling and another startup against the same source files. The temporary fixture is removed after the report is written. Record the command, exit code and JSON report beside the run's platform and storage setup when comparing results.
