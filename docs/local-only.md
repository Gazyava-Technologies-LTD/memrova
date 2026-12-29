# Local Only on Linux (T08)

Run the check with the pinned Node version, a built checkout, Bubblewrap and strace with `--kill-on-exit`. The host must allow user, PID and network namespaces and tracing of child processes within them.

```sh
pnpm build
sh tests/local-only-linux.sh
```

Pass the absolute path to another built checkout as the first argument to test that build. The runner mounts its application files and dependencies read-only. It uses a disposable HOME, projects, synthetic source profiles and Memrova data directory. Bubblewrap puts the runner in fresh network and PID namespaces. The runner starts each Memrova command and daemon under `strace -f -e trace=%network` to trace it and its descendants.

The positive control makes one synthetic IPv4 connection attempt to the documentation address `192.0.2.7`. It has to fail with `ENETUNREACH`, and the classifier has to find the failed `connect` in the trace. The product run must show Unix IPC to its own `agent.sock` and zero nonlocal socket calls. The classifier allows kernel Netlink and unnamed Unix IPC alongside the selected socket. The harness requires an OS trace of an actual connection attempt to validate the test independently of JavaScript instrumentation.

## Checked behavior

- Start a real Local Only daemon with an explicitly selected synthetic Claude Code profile. Append a conversation while it watches the profile. Read the resulting redacted prompt and assistant reply through CLI search and automatic context recovery.
- Start Local Only daemons for OpenCode `2.6.7` and Gemini CLI `0.74.1`. Write a new turn to the SQLite WAL or the registered JSONL transcript after its watcher starts. Search finds the redacted prompt and visible reply. Each source stays local through a private interval and a restart, with one new searchable prompt on resume. Foreign project records, reasoning and private-turn markers stay out of the index and stored cache.
- Trace `autostart plan`, `apply`, `verify` and `uninstall` for both sources. These commands exercise disposable systemd user unit files with the selected source, version and Local Only flag.
- Create and find an evidence-linked memory. Save a structured handoff, read its next step and request local context through the `SessionStart` hook command.
- Restart in pause and Private Mode, append a synthetic turn in each mode and confirm the watcher has denied it. Attempt a memory write in both modes. Retry a consented historical import and verify that the denied turns stay excluded.
- Check that synthetic API-key and URL credentials, ignored directories, attachment payloads, internal context and private content stay out of CLI and daemon outputs and the stored profiles. Query both message and memory FTS indexes. Check the Local Only outbox is empty and the existing linked cache is byte-for-byte unchanged, with its one synthetic queued operation intact.
- Verify that explicit `sync --local` and `setup --local` fail before attempting connections, including with a synthetic paired endpoint configured.

## Recorded run and limits

Linux x64, kernel 6.18.64, Node 24.22.3 and strace 6.13. The build of `71cb28253ed08a783e10c4b9093c29539439ba50` ran in a separate temporary checkout. The IPv4 control was detected. The 20 traced Memrova invocations, including three foreground daemon starts, showed only `AF_UNIX` and zero nonlocal socket calls. Two messages, one evidence-backed memory, source-linked context and an empty Local Only outbox were verified.

The run with OpenCode `2.6.7` and Gemini CLI `0.74.1` traced 52 Memrova invocations, including nine foreground daemon starts. The IPv4 control was detected and the Memrova traces contained only `AF_UNIX`, with zero nonlocal socket calls. The Local Only cache had eight indexed messages and no outbox rows. The preexisting linked cache stayed byte-for-byte unchanged.

This is syscall evidence for the exercised Memrova CLI, foreground daemon, watcher, staging and IPC paths on Linux. The source fixtures write synthetic transcript records. The hook check calls the CLI directly, and the staged units are handled as files in the sandbox. [Privacy rules](security.md) · [T08](testing.md)
