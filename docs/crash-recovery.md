# Process crash recovery on Linux

Build Memrova and run the test from the repository root.

```sh
pnpm build
node tests/crash-recovery.mjs
```

The test uses the Fastify server, SDK and SQLite device caches on IPv4 loopback. It creates a private temporary directory with synthetic messages and a separate deletion journal. The runner sends `SIGKILL` to its own children after they report an exact test checkpoint. A test-only wrapper observes SQLite `COMMIT` on the server connection. A temporary trigger stops a device after it applies a pull page and before it writes the new cursor.

| Check | Expected recovery |
| --- | --- |
| T05, before server commit | The batch has staged two revisions and receipts, and SQLite has spilled uncommitted pages to the WAL. After restart the server has neither revisions nor receipts. Both operations remain in the device outbox. |
| T05, after server commit and before HTTP acknowledgement | The device receives a socket error. A retry sends the same operations and returns the original receipts. The server keeps exactly one revision per operation. |
| T05/T06, during local pull | The cursor, revisions and FTS projection roll back together. The independent offline operation survives. Retrying sync and replaying the old cursor leave both caches converged with the server. |
| T07, after deletion commit and before journal publication | The crash leaves the deletion in the database with the previous journal still on disk. A restart republishes the journal. A stale push hits the deletion barrier. |
| T07, during local tombstone pull and earlier snapshot recovery | An interrupted pull leaves the stale cache and its queue at the old cursor. Retrying removes the deleted message, dependent memory and queued changes. Restoring the earlier snapshot requires the journal. Re-enrollment and an epoch reset reconcile the saved offline cache with the restored server. |

The harness waits for the server child to exit and observes the stale writer lock before removing it from its temporary directory. This is the manual recovery step used after a crash. See [server operations](operations.md).

The assertions check SQLite integrity, persisted receipts and cursors, FTS, context and graph visibility, and deletion of queued derivatives. These checks cover process termination on one Linux host. The disk-full and offline conflict scenarios are covered by `tests/sync-recovery.test.ts`. Power loss, physical storage faults and a move between two hosts require separate testing.
