# Inspect a local context delivery

Use `inspect-context` with the running daemon for your checkout. The command without an ID shows the latest report created by a SessionStart hook in the current scope. With an ID, it can also show a report created by `context` or MCP in the same scope.

```sh
memrova inspect-context --root /path/to/checkout --home /path/to/memrova-home
memrova inspect-context CONTEXT_UUID --root /path/to/checkout --home /path/to/memrova-home --json
```

The local POSIX socket checks the canonical root. The daemon selects its project, current branch, active device identity and storage mode. For a non-Git project it uses the branch specified at daemon startup. A detached Git HEAD has no current branch for this lookup. Use `--local` to require a Local Only daemon. The command uses only the running daemon's database and works without contacting a server. It excludes server-side reports and records from older daemons that lack checkout and branch metadata.

The report is in `result`. It includes the context ID, origin, timestamps, delivery state, budget, warnings, and the IDs and revisions behind inclusion and exclusion decisions. References whose revisions have been purged from the local database are omitted. The packet text and original conversation text are absent. An empty lookup without an ID returns `result: null`. A requested ID outside the current scope returns a local request error, as does an unknown ID.

- `prepared` means the daemon assembled the packet. For example, an empty hook packet stays at this stage.
- `sent` means the daemon finished writing the packet to its local IPC response. The host can still reject or ignore the hook output.
- `acknowledged` requires a separately recorded client acknowledgement. This command only reads the existing state.

Reading a report leaves the delivery log and fingerprints intact. The lookup is available on the desktop by CLI and the user-restricted local socket. The MCP and HTTP APIs expose their existing methods.
