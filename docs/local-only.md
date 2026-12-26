# Local Only on Linux (T08)

Run the check with the pinned Node version, a built checkout, Bubblewrap and strace with `--kill-on-exit`. The host must allow user, PID and network namespaces and tracing of child processes within them.

```sh
pnpm build
sh tests/local-only-linux.sh
```

Pass the absolute path to another built checkout as the first argument to test that build. The runner mounts its application files and dependencies read-only. It uses a disposable HOME, project, Claude Code transcript directory and Memrova data directory. Each Memrova process starts under `strace -f -e trace=%network` in a fresh network and PID namespace. The runner traces its own processes and descendants.

The positive control makes one synthetic IPv4 connection attempt to the documentation address `192.0.2.7`. It has to fail with `ENETUNREACH`, and the classifier has to find the failed `connect` in the trace. The product run must show Unix IPC to its own `agent.sock` and zero nonlocal socket calls. The classifier allows kernel Netlink and unnamed Unix IPC alongside the selected socket. The harness requires an OS trace of an actual connection attempt to validate the test independently of JavaScript instrumentation.

## Checked behavior

- Start a real Local Only daemon with an explicitly selected synthetic Claude Code profile. Append a conversation while it watches the profile. Read the resulting redacted prompt and assistant reply through CLI search and automatic context recovery.
- Create and find an evidence-linked memory. Save a structured handoff, read its next step and request local context through the `SessionStart` hook command.
- Restart in pause and Private Mode, append a synthetic turn in each mode and confirm the watcher has denied it. Attempt a memory write in both modes. Retry a consented historical import and verify that the denied turns stay excluded.
- Check that synthetic API-key and URL credentials, ignored directories, attachment payloads, internal context and private content stay out of CLI and daemon outputs and the stored profiles. Query both message and memory FTS indexes. Check the Local Only outbox is empty and the existing linked cache is byte-for-byte unchanged, with its one synthetic queued operation intact.
- Verify that explicit `sync --local` and `setup --local` fail before attempting connections, including with a synthetic paired endpoint configured.

## Recorded run and limits

Linux x64, kernel 6.18.64, Node 24.22.3 and strace 6.13. The build of `0ac9e29cac0d8fb8faec2954861302b0287ac4bf` ran in a separate temporary checkout. The IPv4 control was detected. The 20 traced Memrova invocations, including three foreground daemon starts, showed only `AF_UNIX` and zero nonlocal socket calls. Two messages, one evidence-backed memory, source-linked context and an empty Local Only outbox were verified.

This is syscall evidence for the exercised CLI, foreground daemon, watcher and IPC paths on Linux. It does not cover requests made by native agent applications, every server or integration command, or other operating systems. The hook check calls the CLI directly. Pause and Private Mode cover turns the watcher actually observes while active. [Privacy rules](security.md) · [T08](testing.md)
