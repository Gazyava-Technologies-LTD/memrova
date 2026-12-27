# Gemini CLI 0.74.1 SessionStart evidence

The official Linux CLI delivered `SessionStart` context on startup and `--resume latest`. A loopback Gemini endpoint received the context together with the original user prompt before it returned the synthetic answer. The fixture used command hooks without MCP.

## Settings and stdin

Use the user `~/.gemini/settings.json` or the workspace `<root>/.gemini/settings.json`. A command hook accepts a shell command string and a timeout in milliseconds. Use one literal matcher per source. `startup|resume` did not match either source. The hook system also accepts `clear`, which this fixture leaves out. [Gemini CLI hook reference](https://geminicli.com/docs/hooks/reference/) · [0.74.1 hook planner](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/hooks/hookPlanner.ts)

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          {
            "name": "local-context",
            "type": "command",
            "command": "/absolute/path/to/local-hook",
            "timeout": 5000
          }
        ]
      },
      {
        "matcher": "resume",
        "hooks": [
          {
            "name": "local-context",
            "type": "command",
            "command": "/absolute/path/to/local-hook",
            "timeout": 5000
          }
        ]
      }
    ]
  }
}
```

Gemini writes one JSON object to the command's stdin and closes the stream. The fixture received `hook_event_name`, `source`, `cwd`, `session_id`, `transcript_path` and `timestamp`. The process working directory and `GEMINI_PROJECT_DIR` agreed with `cwd`. `GEMINI_SESSION_ID` agreed with `session_id`. The startup and resumed session had the same ID and both events carried a transcript path. The source permits an empty path when the recorder is unavailable. Authorize the canonical event working directory against the specific workspace configured for the hook. [0.74.1 event input](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/hooks/hookEventHandler.ts) · [0.74.1 command runner](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/hooks/hookRunner.ts)

With folder trust enabled, a headless launch in an untrusted workspace exited with code 55 before invoking the hook or reaching the endpoint. After explicit trust within the disposable profile, the workspace hook ran and Gemini recorded it in `trusted_hooks.json`. A user-scoped hook also ran in a second trusted workspace. The fixture's working-directory guard returned empty output there. Setting `hooksConfig.enabled` to `false` or listing the command's name in `hooksConfig.disabled` suppressed execution. [0.74.1 workspace trust](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/cli/trusted-folders.md) · [0.74.1 hook registry](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/hooks/hookRegistry.ts)

## Output, failure and recording

Write a single JSON object to stdout on success. For a denied workspace or unavailable context, return `{}` and keep any diagnostics free of context. A timeout left the user prompt intact and delivered no context. In this release, valid context JSON on stderr was delivered even when the hook exited with code 1. The runner parses stderr when stdout is empty, and the aggregator can use parsed output from a failed hook. [0.74.1 command runner](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/hooks/hookRunner.ts) · [0.74.1 output aggregation](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/hooks/hookAggregator.ts)

```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "<memrova-context>fixture context</memrova-context>"
  }
}
```

Gemini escapes angle brackets in `additionalContext` and adds its own literal `<hook_context>` wrapper. The first request had the escaped Memrova marker inside that wrapper, followed by two newlines and the unchanged prompt. The saved headless JSONL stored both the wrapper and prompt in one user text part. The literal native wrapper is the boundary for excluding injected context from history. A filter that drops the entire part also drops the original prompt. The interactive source adds the wrapper as a separate user history message. [0.74.1 hook output types](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/hooks/types.ts) · [0.74.1 CLI](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/cli/src/gemini.ts)

On resume, the native history converter ignores the earlier user message starting with `<hook_context>`, including its original prompt. Gemini then appends a `$patch.removeIds` for that message. The collector can preserve the original prompt if it reads the session before the native removal. A replay of the active conversation after that patch excludes the removed message. [0.74.1 session converter](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/utils/sessionUtils.ts)

## Reproduce the check

```bash
sh tests/gemini-start-harness.sh /path/to/google-gemini-cli-0.74.1.tgz
```

The test verifies the official archive's SHA-512 digest before running Linux Bubblewrap with a temporary home and only loopback networking. It uses a synthetic API credential with the local response fixture. [Gemini CLI 0.74.1 package](https://www.npmjs.com/package/@google/gemini-cli/v/0.74.1)

Run the same fixture with the installed Memrova hook and local history collector after building Memrova.

```bash
pnpm build
sh tests/gemini-start-harness.sh /path/to/google-gemini-cli-0.74.1.tgz --memrova
```

This mode seeds a disposable handoff and runs `integrations apply` twice, `verify` and `uninstall` with `--startup-hook --harness-version 0.74.1`. The two native requests in the approved workspace contain distinct Memrova context packets, and `inspect-context` confirms both as sent by the hook. The fixture disables the registered MCP server in native workspace settings for these requests. A different trusted workspace receives a plain prompt without Memrova context. The Local Only collector indexes both original prompts and replies. The injected text is absent from messages and FTS. Explicit replays recognize two active messages before resume and three after native removal, with zero new copies. Both original prompts remain in FTS, and uninstall restores the selected profile settings byte for byte.

The checks cover Linux headless startup and resume with synthetic responses. Interactive operation, other releases and platforms, real provider responses, and cross-device transfer remain unverified by this fixture.
