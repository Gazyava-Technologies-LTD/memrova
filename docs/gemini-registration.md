# Gemini CLI MCP registration

Use the existing registration commands with `--source gemini-cli` and the selected `.gemini` directory as `--path`. For the default user profile, this is `~/.gemini`. A project's `.gemini` directory is also a native configuration location. Use the same project root and Memrova data directory for each command. [Gemini CLI 0.74.1 MCP documentation](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/tools/mcp-server.md)

```bash
memrova integrations plan --source gemini-cli --path "$GEMINI_PROFILE_DIR" \
  --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations apply --source gemini-cli --path "$GEMINI_PROFILE_DIR" \
  --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations verify --source gemini-cli --path "$GEMINI_PROFILE_DIR" \
  --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations uninstall --source gemini-cli --path "$GEMINI_PROFILE_DIR" \
  --root "$PWD" --home "$MEMROVA_HOME"
```

Registration adds `mcpServers.memrova` to `settings.json` with the local executable and argument list. A changed file is backed up in the profile. Comments and other settings are preserved. Gemini CLI 0.74.1 accepts comments in UTF-8 settings and rejects a byte-order mark and trailing commas. An unmanaged entry, an edited owned command, or a local MCP allow/deny rule that blocks the server is reported as a conflict. Uninstall can remove the owned entry after a policy change.

`verify` checks the owned configuration and lists the Memrova tools through a direct stdio connection. Gemini CLI controls whether that connection is available in a particular workspace. Review workspace trust and effective project or organization policy in Gemini CLI. Default registration installs MCP and preserves native confirmation and workspace trust settings. Agent-issued tool calls remain unverified. [Gemini CLI 0.74.1 workspace trust](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/cli/trusted-folders.md)

## Optional startup context

On Gemini CLI 0.74.1 for Linux x64, add `--startup-hook --harness-version 0.74.1` to the plan and apply commands. This also works for an existing MCP-only registration. Check the selected file and root before applying. Gemini executes the installed command and may send its result to the configured model provider. Its own native session file can contain that context, including when Memrova runs with `--local`. Restrict this option to a trusted profile, workspace and provider. Use the same root and Memrova home for the running daemon.

The selected profile gets one named `memrova` command with a 5,000 ms timeout. A wildcard event matcher lets the command examine the native trigger. It returns context for startup and resume only. The command checks the session ID and working directory against Gemini's environment, the current process directory and the registered root. A disabled hook policy blocks installation. The installer leaves workspace trust unchanged. The service suppresses new automatic context while paused or private and for excluded roots. Existing context in a resumed native transcript can still reach the model.

Run `memrova inspect-context` with the same home and root to check the daemon's last hook receipt. The receipt alone does not establish model comprehension. The separate [native transport check](gemini-start-evidence.md) verifies that a local model endpoint received a source-linked packet with MCP disabled. The [live reader](gemini-live.md) separates the injected block from the user's headless prompt. [Tagged hook reference](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/hooks/reference.md#sessionstart)

Verification and uninstall recognize a previously installed hook even without the optional flags. To switch back to MCP alone, uninstall and reapply without `--startup-hook`. Restart Gemini CLI after configuration changes.

## Reproduce the isolated Linux check

Pass the official npm archive for `@google/gemini-cli@0.74.1` and build Memrova. The check verifies the package integrity digest and uses Bubblewrap with a temporary home and no external network. [Gemini CLI 0.74.1 package](https://www.npmjs.com/package/@google/gemini-cli/v/0.74.1)

```bash
pnpm build
pnpm exec vitest run tests/gemini-registration.test.ts
sh tests/gemini-registration-harness.sh /path/to/google-gemini-cli-0.74.1.tgz
```

The native client lists the installed server as disabled in an untrusted workspace. After the test explicitly trusts the synthetic workspace in its disposable profile, it reports Memrova connected. Repeating apply and uninstall preserves the foreign entry and restores the commented settings byte for byte. The check uses no account, token or model request.
