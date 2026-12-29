# Watch multiple profiles with one daemon

Run the [five-source benchmark](multi-source-scale.md) to check startup, indexing under contention and repeated idle scans. The [600-second rerun](acceptance-recheck.md#t17-measurements) met the mean CPU and memory targets on Linux x64. Peak memory and the limits of the hardware test are reported separately.

Use `--sources` to watch several approved profiles under the same Memrova home, project and canonical working directory. One daemon serves the local socket, maintains separate source cursors and shares the selected project's search index. Paired mode binds each named profile to that project and sends accepted messages through the same outbox. Local Only writes to a separate cache with no sync.

Create a private UTF-8 JSON file outside shared repositories. Replace every example path with the canonical absolute path on this device. Choose stable profile names, even for multiple installations of the same agent.

```json
{
  "version": 1,
  "sources": [
    { "source": "claude-code", "profile": "work-claude", "path": "/home/demo/.claude", "auto_checkpoint": true },
    { "source": "codex", "profile": "work-codex", "path": "/home/demo/.codex" },
    { "source": "opencode", "profile": "work-open", "path": "/home/demo/.local/share/opencode/opencode.db", "harness_version": "2.6.7" },
    { "source": "gemini-cli", "profile": "work-gemini", "path": "/home/demo/.gemini", "harness_version": "0.74.1" }
  ]
}
```

```sh
chmod 600 "$HOME/sources.json"
memrova daemon --local --project demo --root "$(pwd -P)" --branch main \
  --sources "$HOME/sources.json"
```

Use a second terminal in the same project with the same Memrova home.

```sh
memrova collectors --root "$(pwd -P)" --local --json
memrova search "approved fixture"
```

Each status identifies the source and its one-based position in the file. The report omits profile names, paths, prompts and parser exceptions. Counts are accepted insertions and updates since the current daemon started. An OpenCode scan updates them on completion or failure. `last_scan` gives the last collector report time. A ready collector may have found no matching records. This command works for single-profile daemons as well. A request from a different root is refused. Omit `--local` for paired mode.

| State | Meaning |
| --- | --- |
| `ready` | Latest scan completed without a reported issue. |
| `scanning` | OpenCode is processing a large snapshot. The last completed counts remain available. |
| `partial` | A file or reply is incomplete. Subsequent scans retry it. |
| `blocked` | The reader found a record or schema it could not process. Check the pinned version and source format. |
| `unavailable` | A source or operation failed. The watcher will retry. |
| `suppressed` | The daemon started with `--private` or `--paused`. |

## Scope and restart

- The manifest can contain 1 to 32 entries and at most 64 KiB. It must be an owner-controlled regular file with no links and no group or world write access. Duplicate keys, profile names or paths, unknown fields, unsupported versions and relative or symlinked profile paths are rejected before starting collectors. A missing source may appear later. Use the same names for [historical imports](import-exports.md) to preserve message identity.
- Use `--sources` in place of `--source`, `--profile`, `--path`, `--harness-version` and `--auto-checkpoint` on the daemon. Historical import requires its own command and consent. The list is read once per launch. Restart the daemon to change it. One source's transient read or format error leaves the others running.
- The optional `auto_checkpoint` flag is for [Claude Code](registration.md#automatic-transcript-recovery) and [supported Codex sessions](codex-recovery.md). [OpenCode](opencode-live.md) accepts 1.19.6 or 2.6.7. [Gemini CLI](gemini-live.md) accepts 0.74.1. Collecting logs does not install agent hooks or enable model context transmission.
- The Claude Code and Codex watchers check file identity and metadata on each scan. A fully consumed transcript is reopened after a detectable change or daemon restart. Changed files still go through the durable cursor checks, including files replaced with the same modification time. Partial and failed reads are retried.
- Pause the whole list with `--paused` or `--private` before the sensitive exchange. Resume with the same project, profile names and cache. Keep the system clock accurate. The Claude Code and Codex watchers also record the interval locally to filter late files during a subsequent authorized import. Already collected messages stay in memory. Stopping a daemon alone does not start a private interval.

## Startup and checks

For [systemd staging](autostart.md), supply `--sources /absolute/path/to/sources.json` in addition to the service's `--path UNIT`. The generated unit pins the reviewed file's SHA-256. A changed file produces a verification conflict and cannot silently expand collection on restart. To replace a list, remove the original unit first, then plan and apply the new selection. If the file changed or was lost, supply the original `--sources-sha256` from the saved plan along with the same `--sources` path to uninstall only the matching unit.

```sh
pnpm build
pnpm exec vitest run tests/sources.test.ts tests/history.test.ts
node tests/multi-source.mjs
sh tests/devices-linux.sh
```

The Linux CLI test covers a mismatched file digest, four synthetic profiles, a source-linked Claude checkpoint, recovery from a blocked reader, suppression through restart, foreign-root refusal and nine messages with no duplicate revisions. The [two-device test](live-device-check.md) exercises paired mode, a private interval and recovery from a temporary OpenCode schema mismatch while Gemini CLI keeps syncing.
