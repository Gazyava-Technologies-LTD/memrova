# Markdown export

Use `export markdown` during offline server maintenance to create a readable view of current memory. Stop the server and use a new directory outside the server home. The parent of the target directory must already exist.

```sh
memrova export markdown --home /srv/memrova --target /private/recovery/memory-view
```

The command writes `decisions.md`, `preferences.md`, `architecture.md`, and `tasks.md` under `global/` and each `projects/<project-id>/` directory. Each entry identifies its current revision, memory status, source message IDs, and branch when available. Task memories include their lifecycle when recorded. A verified status refers to the original verification snapshot.

This view includes current project-level and branch-level memories. It excludes device- and worktree-specific memories, expired or outdated memories, completed task memories, and conflicts. A memory is omitted when its source is missing, deleted, conflicted, newer than the memory revision, or belongs to an inconsistent branch. Source references are opaque IDs. The export only reads the applicable memory and source metadata, so credentials, original conversation text and attachments stay in server storage.

The files put historical text in literal code blocks inside blockquotes. CommonMark and GFM render HTML, links and attachment syntax in those blocks as text. Terminal and directional control characters are written as visible Unicode escapes. Treat the resulting files as sensitive plain text and keep the target private.

Use the separate canonical `memrova export --home DIR --target FRESH_DIR` for portable JSONL and recovery. The Markdown view is for reading. See [offline backup and recovery](operations.md).

## Verification

```sh
pnpm build
pnpm exec vitest run tests/markdown-export.test.ts tests/backup.test.ts
```

The tests use synthetic server databases and the built CLI. They check project isolation, current revisions and status labels, source filtering, literal rendering structure, and rejection of an active writer or unsafe destination.
