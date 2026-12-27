# Let OpenCode request local context

Use the optional plugin on a trusted Linux x64 installation. The regular OpenCode registration installs only MCP. The plugin runs local JavaScript and can put Memrova history into outgoing model requests. Review the project, profile, model, provider endpoint and OpenCode server access before you enable it. A Local Only daemon keeps Memrova data on the device. OpenCode and the configured model provider can still receive, store or transmit the injected text.

## Configuration

Check the installed release with `opencode --version`. Set `OPENCODE_CONFIG_DIR` to the canonical user configuration directory, `PROJECT_ROOT` to the exact Git checkout root served by the daemon and `MEMROVA_HOME` to its data directory. Replace the illustrative `provider/model` with the exact native provider ID and model ID. Confirm the command paths, file list and selected model in the plan before applying.

```sh
opencode_registration() {
  memrova integrations "$1" --source opencode --harness-version 1.19.6 \
    --path "$OPENCODE_CONFIG_DIR" --root "$PROJECT_ROOT" --home "$MEMROVA_HOME" \
    --startup-hook --context-model provider/model
}
opencode_registration plan
opencode_registration apply
opencode_registration verify
```

Restart OpenCode and use a top-level session in the selected directory. The daemon must be running and able to identify the current branch. Use `memrova inspect-context` in the same project with the same home to review the last hook receipt. A receipt records what the daemon returned. It cannot confirm what the provider received or what the model understood. Use `opencode_registration uninstall` and restart OpenCode to remove both registered components. Register again without the two optional flags to keep only MCP. Reapplying an existing profile without the flags retains its selected features.

## Boundaries

The plugin requests a fresh packet for qualifying provider requests, including subsequent steps. Every eligible session under this grant has access. Neither the provider name nor the model ID verifies the actual provider URL. Other plugins and the harness can change request contents. Do not select a profile or server shared with untrusted clients. A stopped service, paused or private workspace, exclusions, unsupported session or root mismatch leaves the request without a new packet. Disabling this hook does not remove previously transmitted content.

On 1.19.6 the managed plugin is `plugins/memrova.js`. It checks the current directory and worktree, the saved session directory, project ID, version, parent and workspace fields, pending revert and selected provider/model. The experimental system hook cannot distinguish a title request using the same model from the main turn. Treat such auxiliary requests as included in the grant. Use a distinct small model for titles or pre-title the session if required. The OpenCode server resolves the executing directory from the saved session. A caller-supplied working directory cannot narrow access to an existing session. [1.19.6 native checks and limitations](opencode-start-v1-evidence.md)

[Read-only history collection](opencode-live.md) is a separate choice. It does not require the context plugin.

For 2.6.7 use the same commands with `--harness-version 2.6.7`. The plugin is `plugins/memrova/index.js`. This client automatically discovers the directory and awaits a `context` hook for each agent model step. The plugin checks the location and project directories, workspace, session location and project, parent, fork, pending revert and selected model. The public session API omits the release number. Check your installation before enabling or updating the plugin. Title generation, compaction and transient generation have distinct hooks and receive no packet from this integration. [2.6.7 native checks](opencode-start-v2-evidence.md) · [Tagged model request API](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/server.mdx#model-requests)
