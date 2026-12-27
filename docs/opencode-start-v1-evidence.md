# OpenCode 1.19.6 startup context

The pinned Linux x64 CLI loaded a local JavaScript plugin and sent a synthetic Memrova packet as a system message to a loopback model endpoint. The original user prompt arrived as a separate user message. The endpoint collected the request before returning its fixed answer. The same approved session received the packet through the Session HTTP API and when resumed with `opencode run --session`. The fixture had zero MCP servers.

## Hook and session scope

The experimental hook `experimental.chat.system.transform` is awaited during request preparation. It receives `{ sessionID, model }` and a mutable `{ system: string[] }` output. Append a string to `output.system` to preserve the built-in prompt. OpenCode can join adjacent system strings before dispatch. The OpenAI-compatible provider tested here serialized the packet in a `system` message ahead of the conversation. Other providers may use different wire fields. [Hook signature](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/plugin/src/index.ts) · [Request preparation](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/llm/request.ts)

The fixture grants access to one session ID, one project ID, one canonical working directory, and one canonical worktree. The plugin checks `project.id`, `directory`, and `worktree` from its initialization context and checks the saved session with `client.session.get({ path: { id: sessionID } })`. It also checks the provider and model IDs. Missing or disabled approval, another session in the same project, a foreign project, and a mismatched subdirectory produced ordinary replies without the packet. [Plugin initialization](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/plugin/index.ts) · [Session handler](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts)

The Session API routes a request for an existing session into that session's saved directory. In the test, supplying a different `x-opencode-directory` with the approved session ID still selected the approved session and delivered the packet there. The hook's directory checks confirm the executing workspace. Access to an OpenCode server and its session IDs needs its own authorization boundary. [Workspace routing](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/server/routes/instance/httpapi/middleware/workspace-routing.ts)

The hook can run for every provider request. Its input has no agent or purpose field. The first turn of a default-titled session may generate a title with the same session ID. The fixture chose a distinct small model and the plugin's model check kept the packet out of the title request. OpenCode can fall back to the main model for title generation, in which case a session-and-model check alone cannot distinguish the two requests. A pre-existing custom title bypasses title generation on the tested path. These conditions matter when consuming a startup grant exactly once or choosing the destination model. [Title generation and prompt loop](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/prompt.ts)

## Plugin loading and transcript

Local JavaScript and TypeScript files load automatically from the selected profile's `plugins/` directory. On Linux the regular profile path is `$XDG_CONFIG_HOME/opencode` or `~/.config/opencode`. OpenCode also reads workspace plugins from `.opencode/plugins/`. Installing executable plugin code is the operator's trust decision. The disposable profile loaded the file without an approval prompt. Running a second OpenCode process with `OPENCODE_PURE=true` skipped the local plugin, and the same session's next model request carried no packet. [Tagged plugin guide](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/plugins.mdx) · [Plugin loader](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/plugin/index.ts) · [Configuration directories](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/config/paths.ts)

The test uses the same `<memrova-context id="...">…</memrova-context>` envelope as Memrova. The packet gets appended during model request preparation and the test checks that the marker is absent from the returned session messages and from the native SQLite message and part rows. The model fixture returns fixed text, so this check covers system-context persistence while a model echo of the packet remains outside its scope.

## Reproduce the test

The test needs Linux x64 with Bubblewrap user namespaces, Python 3.11 or later, Git, and the official `opencode-linux-x64.tar.gz` for 1.19.6. It verifies the archive SHA-256 through the shared native harness before binding the binary read-only. The OpenCode server and synthetic model are inside the same loopback-only Bubblewrap namespace and use a temporary home. [Release archive](https://github.com/anomalyco/opencode/releases/tag/v1.19.6)

```sh
python3 tests/opencode-start-v1.py /path/to/opencode-linux-x64.tar.gz
```

## Installed Memrova plugin

The `--memrova` run uses the built CLI to apply, verify, and uninstall the plugin in a disposable OpenCode profile. A Local Only daemon serves a synthetic handoff and source reference over its Unix socket. The activation uses `--startup-hook --context-model fixture/fixture`. It grants eligible requests from ordinary top-level sessions in the exact registered Git root for that provider and model. The same grant can admit auxiliary requests that use the approved model.

```sh
pnpm build
python3 tests/opencode-start-v1.py --memrova /path/to/opencode-linux-x64.tar.gz
```

The registered plugin delivered the handoff and source reference to the system prompt in a new OpenCode session and in one that predated registration. The captured packet ID matched Memrova's Inspector receipt with `origin: hook` and `delivery: sent`. The test disables the registered MCP endpoint through a temporary OpenCode override during model calls and checks there were no tool calls. The marker and handoff text were absent from the model payloads for a different model, a foreign Git root, a subdirectory, and a child session. The model still received the prompt and returned its synthetic answer when the daemon stopped or the plugin was removed. The native SQLite message and part rows stayed free of the marker and the packet contents.
