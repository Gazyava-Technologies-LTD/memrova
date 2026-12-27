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

`verify` checks the owned configuration and lists the Memrova tools through a direct stdio connection. Gemini CLI controls whether that connection is available in a particular workspace. Review workspace trust and effective project or organization policy in Gemini CLI. Registration is limited to MCP and keeps native confirmation and workspace trust settings intact. Automatic context delivery and agent-issued tool calls remain unverified. [Gemini CLI 0.74.1 workspace trust](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/cli/trusted-folders.md)

## Reproduce the isolated Linux check

Pass the official npm archive for `@google/gemini-cli@0.74.1` and build Memrova. The check verifies the package integrity digest and uses Bubblewrap with a temporary home and no external network. [Gemini CLI 0.74.1 package](https://www.npmjs.com/package/@google/gemini-cli/v/0.74.1)

```bash
pnpm build
pnpm exec vitest run tests/gemini-registration.test.ts
sh tests/gemini-registration-harness.sh /path/to/google-gemini-cli-0.74.1.tgz
```

The native client lists the installed server as disabled in an untrusted workspace. After the test explicitly trusts the synthetic workspace in its disposable profile, it reports Memrova connected. Repeating apply and uninstall preserves the foreign entry and restores the commented settings byte for byte. The check uses no account, token or model request.
