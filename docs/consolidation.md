# Consolidate existing memory duplicates

## Schedule consolidation on a running server

Select one existing authoritative project when starting the server.

```sh
memrova server start --home /path/to/server-storage --consolidate-project demo
```

The schedule is off by default. With the flag, the first pass runs after one minute and each pass considers up to eight current fact and decision heads. A pass can look up earlier compatible heads in the project's memory index and can write up to eight archive revisions and eight canonical revisions. It advances in ID order and wraps at the end so changes behind its cursor get another chance. The cursor starts over at process restart and an unsuccessful pass retries the same page. Pause by stopping the server or restarting it without the flag.

The same eligibility and evidence checks apply under a single transaction on the live server's project database. Commits send the ordinary stream change notification. Devices then pull the new revisions. Archived copies remain linked to the active claim, so confirmation of an actual deletion follows the usual dependency walk and publishes the configured deletion journal. Automatic archival creates ordinary revisions and leaves the deletion barrier unchanged.

## Review and apply an offline plan

Run this offline maintenance command on the machine that holds the authoritative server database. Stop the Memrova server before previewing or applying. The command takes the same storage lock as the server and backup tools. Select an existing project and give its server storage path explicitly.

```sh
memrova memory consolidate preview --home /path/to/server-storage --project demo --json
memrova memory consolidate apply --home /path/to/server-storage --project demo --confirmation PREVIEW_HASH --json
```

The preview shows the number of records scanned, the IDs that would be archived, each remaining canonical ID, and the resulting citation counts. It contains no claim or message text. Apply checks the confirmation against the current stream boundary and recomputes the plan under the write lock. If the preview has changed, run it again and use its new confirmation.

Each preview considers up to 64 current fact and decision heads in ID order. If `next_after` has a value, pass it as `--after ID` to the next preview and repeat that flag on its apply. A preview with zero matches can still have another page.

Eligible claims have identical text, status, scope and metadata. They are inferred or unverified and share the same owner or device trust class and compatible source branches. The command skips locked and pinned claims, open conflicts, structured verification, graph-linked copies, and claims with changed, conflicted or recursive evidence. It keeps the first compatible ID in sort order and respects the limit of 64 distinct source messages. When two citations cite the same message, the merged citation retains the conversation ID if either one supplies it.

The canonical record receives a new revision when its citations change. Each duplicate receives an `outdated` revision linked to the canonical record. Existing versions and the original source messages stay available in history. Archived IDs are hidden from search and context and are protected from delayed edits. Deleting a source purges the archived copies associated with affected claims. The existing deletion policy rebuilds the canonical claim from independent verbatim evidence when possible. Deleting the canonical record also purges its archived copies. Devices receive these changes through regular synchronization after the server restarts. A deletion journal applies to older snapshots. A snapshot from before consolidation can require running maintenance again.

Both methods cover exact matches within authoritative project streams.

The component tests use synthetic sources, two independent caches and a restored copy. After building, the CLI check creates its own temporary server directory.

```sh
pnpm exec vitest run tests/consolidation.test.ts tests/scheduled-consolidation.test.ts
pnpm build
node tests/consolidation-cli.mjs
```
