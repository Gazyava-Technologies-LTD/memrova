# Linux systemd user unit

Memrova can prepare a systemd user unit for one foreground daemon and one selected project root. Provide an absolute `.service` path in an existing, user-owned directory with no group or world write access. Provide the project ID, root and Memrova data directory explicitly. A non-Git project also needs `--branch`. `--local` selects Local Only. For a paired daemon, the user session needs access to its existing Secret Service credentials.

This example stages the unit in a temporary directory. Review the unit text from `plan` before applying it.

```bash
scratch=$(mktemp -d)
mkdir "$scratch/units"
memrova_unit() {
  memrova autostart "$1" --path "$scratch/units/memrova-demo.service" \
    --root "$(pwd -P)" --project demo --home "$scratch/data" --branch main --local
}
memrova_unit plan
memrova_unit apply
memrova_unit verify
memrova_unit uninstall
```

Use [one manifest for several collectors](sources.md) with `--sources /absolute/path/to/sources.json`. The unit pins its digest. Keep the reviewed plan for removal after a manifest change.

For [Gemini CLI](gemini-live.md) select `--source gemini-cli --profile NAME --profile-path DIR --harness-version 0.74.1`. Use the canonical runtime directory containing the project registry.

For [OpenCode](opencode-live.md) use `--source opencode --profile NAME --profile-path DB --harness-version 2.6.7` or select release `1.19.6`. The user unit requires an existing canonical database file.

Add `--source codex` or `--source claude-code` with `--profile NAME --profile-path DIR` to watch a selected profile. The profile path is separate from the unit path. The unit passes `--private`, `--paused` and `--auto-checkpoint` to the daemon when specified. Automatic checkpoints require Claude Code or the [supported Codex exec release and turn format](codex-recovery.md). [History collection](harness-checks.md) · [Automatic transcript recovery](registration.md)

`apply` creates a private unit and leaves existing files byte-for-byte intact. `verify` checks its ownership, contents and launch paths. `registered` means the file matches the requested configuration. A separate operator action in the user manager is required to activate the unit. When enabled there, the unit targets the user's `default.target`.

Stop and disable any unit you activated before removing its file. Use the same registration options for `uninstall`. If an existing unit occupies the path, its contents changed, or the selected options differ, Memrova reports a conflict. If an edit arrives during removal, Memrova restores the edited file where possible. If another file has taken its place, Memrova preserves the edited copy at the reported path. The data directory and neighboring units are preserved.

## Verification

```bash
pnpm exec vitest run tests/autostart.test.ts
MEMROVA_SYSTEMD_ANALYZE=1 pnpm exec vitest run tests/autostart.test.ts
```

The optional native probe runs `systemd-analyze --user --generators=no verify` through Bubblewrap with a disposable HOME and an unshared network. Debian 13 Linux x64 and systemd 257.13 accepted the generated unit, including quoted paths, literal percent and dollar characters, and the foreground daemon arguments. Systemd accepts quotes and backslashes in arguments but rejects them in the executable path itself. Login-time startup, activation on a live user manager, and other platforms require separate checks. [systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) · [T16](testing.md)
