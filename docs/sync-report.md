# Verify a transfer across machines

Use the same Memrova build and project ID on all three hosts. This check is read-only and local. It neither contacts another host nor runs a sync. Access to the selected Memrova home is required. There is no remote endpoint for the report.

## A reproducible T03 record

1. Use a disposable project with the same Git remote and branch in two different checkouts. Record the client versions, Git commit on each side and the Memrova build. Authorize only the selected profiles. Register the receiving [startup hook](registration.md) and review its trust in the client. A daemon on each device must use the same project ID. Start the optional automatic checkpoint watcher on the Claude Code side before creating the new conversation.
2. On A, record a decision, discarded approach, check and next step in Claude Code. Leave one synthetic uncommitted file while transferring other work via Git. Wait for A's queue to empty and B to receive the change. In a new Codex session on B type only `продолжай`. Before allowing edits, check whether Codex identifies the goal, decision, test claim, failed approach, outstanding step, exact source and missing file. Compare the claimed result to actual test evidence. Record what the client displayed. Check [the latest hook report](inspect-context.md) on B. A sent packet alone cannot pass this step.
3. Transfer the missing file via Git. Check the warning again. Disconnect B, make two independent edits and edit the same revision differently on both devices. Capture the reports while B has queued work. Reconnect and allow both daemons to catch up. Inspect the conflict and resolve it as the owner. Stop creating new work before comparing.
4. Collect these reports locally. Use `device` on A and B with their respective homes. Run `server` on the single active writer.

```sh
memrova sync-report device --home "$DEVICE_HOME" --project export --json
memrova sync-report server --home "$SERVER_HOME" --project export --json
```

5. Compare the entire `state` object across all three reports. On both clients, `queue.pending` and `queue.rejected` must be zero. After owner resolution `state.unresolved` should also be zero. Check that the independent changes and both conflicting variants are each present once in revision history. Repeat synchronization and confirm that the reports are unchanged. Identical counts with different digests require investigation. Avoid overwriting a divergent database.

## What is compared

The v1 digest includes project stream, server epoch, all retained revisions in server sequence order, current heads, evidence links, conflict records and deletion markers. It covers the serialized payloads, authors, timestamps, IDs and revision lineage. Each side hashes an ordered SQLite read snapshot one row at a time. A busy project may change between snapshots. Recheck after writes stop. A large report can temporarily delay WAL reclamation.

The output includes counts and one SHA-256 digest. It omits text, individual identifiers, credentials and cursor secrets. Treat reports as private diagnostics. The server has no device queue, so its `queue` field is null. A pending local operation has no server revision yet and is counted separately. Unknown projects and devices without a completed pull cannot produce a comparable report. Local Only storage has no paired counterpart.

The report compares synchronized history. It cannot certify completeness of original chat ingestion, derived search indexes, the contents of Git checkouts or the behavior of a model. The [native transport test](registration.md#native-client-transport-check) runs this command during a loopback TCP interruption, after reconciliation, after conflict resolution and after another sync. A full multi-host run still needs independent machines and authorized live clients.
