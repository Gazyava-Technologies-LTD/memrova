# Backup, recovery, and data transfer

The server and offline maintenance commands share a writer lock. Stop the server and any direct database writers before using offline snapshot, export or deletion journal commands. For a running server, use the online facility below. A maintenance command exits if the storage is in use. If the process crashed, confirm that every writer has stopped, then remove the empty `.memrova-writer` directory before retrying. Treat a destination left behind by an interrupted restore or import as incomplete and use a fresh path for the retry.

## Encrypted server snapshots

Use a private working directory and create a recovery key outside the server home. Keep a recoverable copy of the key separately from the archives. Both the snapshot and deletion journal require this key for recovery.

```sh
memrova backup keygen --key-file /private/keys/memrova.key
memrova backup create --home /srv/memrova --path /private/recovery/snapshot.mrv --key-file /private/keys/memrova.key
memrova backup verify --path /private/recovery/snapshot.mrv --key-file /private/keys/memrova.key
```

A snapshot contains the global and catalogued project databases at the same offline boundary. Creation publishes the AES-256-GCM archive after checking the encrypted package, database checksums, stream epochs and sequences, schema versions, and SQLite integrity. Verification uses a private temporary directory. Set `TMPDIR` to a private, suitable volume if the default temporary filesystem is unsuitable. File-based snapshots support up to 8 GiB of combined plaintext including a manifest up to 4 MiB. Older v1 builds may be limited to 128 MiB. The journal and portable JSONL bundle each retain their 128 MiB limit. Snapshots preserve [approved text attachments](portable-attachments.md) in schema 5 project databases. The verifier checks the stored content hashes. Untracked files in a nonempty `blobs` directory cause an error.

Maintain independent copies of verified archives and separate authenticated deletion journals. Retain the previous verified archive until a new snapshot passes verification. Deletions committed after the latest independently preserved journal may be unknown during disaster recovery. Operations staff must establish the freshness of the journal before opening a destination for writes.

## Scheduled and manual online backups

Create a private backup directory owned by the service account. Store the recovery key and the deletion journal outside that directory and the server home. Keep the current journal on independent storage. Run the server as the sole writer, with local WAL databases and private temporary space.

```sh
mkdir -m 700 /private/backups
memrova server start --home /srv/memrova --journal /separate/latest-deletions.mrv \
  --key-file /private/keys/memrova.key --backup-dir /private/backups
```

With this opt-in flag, startup checks the daily archive, creating it if needed. Rotation runs at UTC midnight, retries a failure after 15 minutes, and uses the 7/4/6 schedule under `daily/`. The server validates existing managed archives on restart. A manual request creates a separate `manual-*.mrv` file at the top level. Manual archives stay until the operator removes them. Monitor free space. The daily policy cannot prune manual archives.

```sh
memrova admin backup start --url https://memrova.example
memrova admin backup status --url https://memrova.example
```

The owner API uses POST and GET on `/v1/backups`, or SDK methods `startBackup()` and `getBackupStatus()`. No path, key, archive, or message content crosses this API. A running job coalesces requests. Check the returned kind, start time, and final state. A scheduled job already running takes precedence and a separate manual request can be sent after it finishes. Manual starts are limited to one per minute. Server status is in memory. A failed job preserves the previous verified result under `latest`. An enabled Telegram bot also accepts `/backup` from its configured owner in private chat. A chat reply reports start or unavailability only. The operator checks the server for completion.

The server pins a read transaction for every database before yielding to another request. The SQLite backup API copies these WAL views incrementally. A worker compacts the private staging copy, seals and verifies the archive, and performs daily retention. Shutdown waits for a running job. Temporary plaintext SQLite copies need private disk space. Keep the recovery key separate. The source page total and snapshot payload must each fit 8 GiB. Keep at least five times the page total plus headroom free in private temporary storage, with extra space on the backup volume for the new archive and retained copies. The server checks free space, WAL mode, database integrity and source identity. External writers and untracked blob stores are unsupported. Local archives do not protect against a lost host. The explicit S3 transfer below is separate from the scheduler. Automatic failover is unavailable.

`node tests/online-backup.mjs` after building tests a global and two project databases, parallel writes, owner-only access, same-day restart, failed snapshot isolation, restoration and a local move with rollback. The test stops the old process before starting the new one and takes a new snapshot before switching back. It uses synthetic data and separate directories on one host.

## Snapshot compatibility and resource use

Local files keep the original v1 header, AES-256-GCM authentication and per-database SHA-256 checksums. Creation hashes the compacted databases, writes the encrypted payload in 1 MiB blocks, then authenticates and verifies a temporary candidate before linking it into place. A failed operation never replaces an existing archive. During restore, decrypted bytes stay in a private temporary file until authentication completes. Only then can the manifest and SQLite databases be opened. Temporary directories are removed on normal completion or a caught error. Inspect private storage for leftover files after an abrupt process or host failure.

Run `node tests/snapshot-compat.mjs /path/to/older/dist/apps/cli/index.js` after building both versions. The small-fixture test reads archives and journals in both directions. Use `node tests/large-backup.mjs` for an online snapshot, recovery and last-byte corruption check. The [million-message check](validation.md#large-snapshot-recovery) is separate. The supported size ceilings are not measurements of successful transfer at those exact sizes.

## Rotate encrypted snapshots

Run this command daily during an offline maintenance window. Stop the server and other storage writers first. Use a dedicated private directory outside the server home. On the first run, supply an empty directory or a new path within an existing private parent. Give the backup operator exclusive write access.

```sh
memrova backup rotate --home /srv/memrova --path /private/recovery/managed --key-file /private/keys/memrova.key
```

The command takes at most one snapshot per UTC day. It retains the newest snapshot in each of the latest seven occupied days, four occupied weeks and six occupied months. Weeks start on Monday. A snapshot can cover several periods. The result lists the current archive, the retained snapshots by period, and the archive names removed in that run. Repeating the command on the same UTC day verifies and reuses the archive.

The directory is bound to the source and key through its encrypted `.memrova-retention.mrv` marker. Rotation verifies every managed snapshot and the new published archive before pruning. Keep the marker and all managed filenames intact. An unrelated file is outside the rotation set. A corrupt managed snapshot, a different source or key, a busy writer, or a backward UTC date blocks pruning. Inspect and preserve any unreadable archive outside the managed directory before trying again. An interruption during pruning can leave expired archives for the next run. Recovery and transfer still require an independently preserved current deletion journal.

An operator-controlled scheduler can run the same command during a recurring offline window. Each run verifies the retained archives and may need temporary space for snapshots and verification. Keep independent backup copies for recovery if the managed volume fails.

## Transfer a verified snapshot to S3

This is an opt-in operator command. Creating a backup, starting the server or opening the panel never initiates an S3 upload. A storage provider may charge for space, writes, reads and transfer. An upload includes a full readback. Confirm your destination and costs first.

Use a private bucket with public access blocked. Grant only GetObject and PutObject on the `memrova/v1/` prefix. The provider must support path-style access, regional SigV4, conditional writes with `If-None-Match: *` and SHA-256 checksums. Set up retention and recovery access independently at the provider. Memrova never lists or deletes remote objects.

Create a private JSON file outside the repository, archive directory and source home. On POSIX, the file must belong to the operator with no group or other access, for example mode 0600. Set all five fields below. A temporary credential can include an additional `sessionToken`. Never paste secrets into the command line. Supply a canonical HTTPS origin without a path, query or login. Plain HTTP is only accepted on the IPv4 loopback address for a local service.

```json
{
  "endpoint": "https://objects.example.invalid",
  "region": "us-east-1",
  "bucket": "private-snapshots",
  "accessKeyId": "REPLACE",
  "secretAccessKey": "REPLACE"
}
```

```sh
memrova backup upload --path /private/recovery/snapshot.mrv \
  --key-file /private/keys/memrova.key --s3-config /private/keys/memrova.s3.json
```

The client opens and verifies the exact encrypted bytes before sending them. It conditionally creates `memrova/v1/<sha256>.mrv` and reads the entire object back to verify the ciphertext digest. A retry of the same archive can report `created: false` after verifying the existing object. A failed operation may have created an object, so retain the local copy. Save the returned SHA-256 receipt alongside your independent recovery records. Neither the key nor the latest deletion journal is part of the transfer.

To retrieve a snapshot, use its trusted 64-character lowercase digest and a fresh destination. The client checks the digest, authenticated encryption, database manifest and SQLite integrity before publishing the local file. It refuses to overwrite an existing destination.

```sh
memrova backup download --sha256 "$RECEIPT_SHA256" --path /private/recovery/download.mrv \
  --key-file /private/keys/memrova.key --s3-config /private/keys/memrova.s3.json
```

Recovery still requires the latest independent deletion journal. Both operations stream a single encrypted object up to 4 GiB with a two-minute timeout per request. Allow space for a private copy and verification. The local snapshot limit is higher. There is no multipart upload or automatic retry.

The Linux test uses AWS SDK for JavaScript 3.1197.0 against a local test endpoint. Run `pnpm exec vitest run tests/s3.test.ts` for invalid input, conditional writes, corruption, denial, stalled reads, size limits and recovery. With the CLI built and `moto[server,s3]==5.1.12` in a disposable Python environment, run `python tests/s3-moto.py` for the CLI round trip. Set `MEMROVA_S3_LARGE=1` for the larger CLI round trip. The emulator test uses synthetic credentials and IPv4 loopback. No external storage provider has been tested.

## Recover or move a server

Freeze writes on the source, then capture the latest deletion journal. Copy the sealed snapshot and journal to the destination over the operator's trusted transfer channel.

```sh
memrova backup journal --home /srv/memrova --path /private/recovery/latest-deletions.mrv --key-file /private/keys/memrova.key
memrova restore --path /private/recovery/snapshot.mrv --journal /private/recovery/latest-deletions.mrv --target /srv/memrova-restored --key-file /private/keys/memrova.key
memrova status --home /srv/memrova-restored
memrova server setup --home /srv/memrova-restored
```

For a move, take the final snapshot after freezing source writes so the destination contains all acknowledged revisions. Use the latest journal from that same source. Restore creates a fresh destination, applies deletion cascades, and resets synchronization epochs. It clears the owner verifier, login tickets, and pairing codes, and revokes archived device grants. Set a new owner password and pair devices again. Review project counts and test authorized search and synchronization before switching the endpoint. Keep the old server stopped until the rollback decision. After new writes, take a fresh snapshot and journal from the active server before switching back so those writes are preserved.

## Portable data export and import

When any project contains attachments, follow the [consent and transfer procedure](portable-attachments.md#export-and-import) and specify `--include-attachments` on export and import. For a separate human-readable view, see [Markdown export](markdown-export.md). The portable bundle is plain JSONL and can contain private conversation content. Store and transfer it with the same care as the original data.

```sh
memrova export --home /srv/memrova --target /private/recovery/portable
memrova data import --path /private/recovery/portable --journal /private/recovery/latest-deletions.mrv --target /srv/memrova-imported --key-file /private/keys/memrova.key
```

The manifest identifies the format and the SHA-256 checksum of each stream file. Stream JSONL records contain message roles and provenance, revision history, dependencies, conflict history, and tombstones. Device grants, owner verifiers, pairing codes, and login tickets stay outside the portable bundle. The importer validates the files and rebuilds the search projections in a fresh storage directory. Running the same import again with the same journal returns without duplicating records. A different bundle or journal requires a fresh destination. The import needs the latest independently captured authenticated deletion journal from the export's source, including for a new server.

Offline snapshots, manual rotation and portable export require a maintenance window. The online scheduler and transfer of already verified encrypted archives can run while the server is active. Coordinate cutover manually.

## Mirror deletions while serving requests

After creating the recovery key, create a private directory on independently protected storage. Give one server exclusive write access. Pass the same two options on every start.

```sh
memrova server start --home /srv/memrova --journal /mnt/recovery/deletions.mrv --key-file /private/keys/memrova.key
```

The server writes the encrypted journal at startup and after every confirmed deletion. It checks the existing file for the same source, nondecreasing stream boundaries and preservation of all prior tombstones before atomic replacement. Use a filesystem that supports hard links, atomic rename and durable directory sync. The mirror is optional. Omitting these flags leaves only the local database barriers and any manual journal copies.

If the mirror fails after local commit, the deletion stays in effect and the server returns HTTP 503 with `deletion_journal_pending`. Repair the storage and restart with the same options or repeat the deletion after obtaining a fresh preview. An empty preview can still refresh the mirror. Verify the journal is current before recovery. Never use an old copy after a mirror failure. A snapshot taken offline may be newer than the last mirror update. Capture a new journal before transfer, or restart with mirroring enabled. Retain the recovery key separately. This workflow does not provision independent media or deliver a journal to S3.
