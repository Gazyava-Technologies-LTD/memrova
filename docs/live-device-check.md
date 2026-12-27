# Live collection across two local devices

The Linux device test runs separate Memrova daemons for A and B against one loopback HTTPS server. Each daemon is paired with its own credentials in a disposable Secret Service. The test generates a certificate for `127.0.0.1` and trusts it for the test processes. B has its own checkout and receives chat messages through the server.

```sh
pnpm build
sh tests/devices-linux.sh
```

Linux prerequisites include OpenSSL, Git, D-Bus, GNOME Keyring and Python with `pexpect`. The shell wrapper makes temporary home, runtime, configuration and data directories and removes them on exit. The latency-only `MEMROVA_BENCHMARK=1` run retains its loopback HTTP setup and skips these live source checks.

| Source | Fixture written on A |
| --- | --- |
| OpenCode `2.6.7` | A minimal SQLite projection in WAL mode with the migration marker, native session and message IDs, and ordered assistant parts. |
| Gemini CLI `0.74.1` | JSONL appended to a disposable registered project transcript with the same project hash, root marker and conversation format tested by the adapter. |

A starts both collectors in one daemon using `--sources` and a temporary UTF-8 JSON file with mode `0600`. The file selects a different profile for each collector. For each source the test writes an eligible prompt and reply after collection starts. B's `search` returns both once under the configured source and profile, with synthetic secrets redacted.

The test inserts an unsupported migration marker into the OpenCode fixture while the daemon is active. Gemini CLI delivers another turn to B during the failure. OpenCode delivers its deferred turn after the marker is removed, with the same daemon still running. The test then restarts A in private mode, writes private turns to both sources, and restarts in regular mode. B returns the same IDs for the earlier messages and the new eligible turns. Preexisting messages, private messages, a foreign project, hidden reasoning and the original secrets are absent from B's search and the server's message revisions. The server and B agree on six message IDs per source with one revision apiece, and both clients report empty queues.

This verifies the path from the supported transcript projections through Memrova to another client cache on a single Linux host. The fixtures are synthetic and the test uses no provider or external server. The OpenCode native dialog has a separate harness. [OpenCode 2.6.7 checks](opencode-events-v2.md) · [Gemini CLI checks](gemini-live.md) · [Device sync](device-sync.md)
