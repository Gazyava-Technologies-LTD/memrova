# Transfer project text attachments

## Attach a reviewed file

Make and verify a pre-upgrade snapshot first. With the writer stopped, select one visible user or assistant text message in the project's history. Provide the original message ID, branch and a local regular `.txt` file below a trusted root. Use the root whose `.memoryignore` rules should apply.

```sh
memrova attachment add --home /srv/memrova --project export --branch main \
  --message "$MESSAGE_ID" --root "$PWD" --path "$PWD/review.txt" --consent
```

The command refuses symlinks, extra hard links, files outside the selected root, invalid UTF-8, text that needs masking and ineligible sources. Review the content yourself. Automatic filters can miss sensitive text. Adding the same bytes to the same revision twice returns `added: false` on the second attempt. Only the participating project upgrades to schema 5. There is no automatic file ingestion, full-text indexing of attachments or device sync of their bytes. Encrypted snapshots include the bytes. A project stays on schema 5 after the last attachment is removed.

Keep the old snapshot, the current independent deletion journal and a verified current snapshot. Older software refuses a schema 5 database. To return to an earlier build, restore its **pre-upgrade** snapshot into fresh storage with the current journal. Review and reconcile subsequent writes separately. The old snapshot cannot include them. Never lower the SQLite version manually.

## Export and import

Stop the server and other writers before exporting. Use the same offline procedure and independently authenticated deletion journal as for a [portable data transfer](operations.md#portable-data-export-and-import). Pass `--include-attachments` on both commands when the export contains project attachments. A portable bundle stores the approved attachment text and conversation history in plain JSONL. Keep the bundle in private storage and transfer it through a trusted channel.

```sh
memrova export --home /srv/memrova --target /private/recovery/portable --include-attachments
memrova backup journal --home /srv/memrova --path /private/recovery/deletions.mrv --key-file /private/keys/memrova.key
memrova data import --path /private/recovery/portable --journal /private/recovery/deletions.mrv \
  --key-file /private/keys/memrova.key --target /srv/memrova-imported --include-attachments
```

Exports without attachments use v1, including when the flag is supplied. When an export contains attachments, manifest v2 lists the record count and SHA-256 digest of `attachments.jsonl` for each affected project. The file sits beside that project's `events.jsonl`. Its UTF-8 records preserve the approved text, attachment ID, content checksum, and the linked message ID, revision and branch. The SHA-256 checksums detect corruption. Trust in the source comes from the operator's transfer process and the authenticated journal. Server verifiers, grants and login credentials stay outside the bundle.

The importer validates attachments against the replayed project history, then applies the supplied deletion journal. A later journal deletion removes the message and its attachments. Projects receiving attachments move to schema 5. The global database and projects with no attachment records remain on schema 4. Use a build with schema 5 support to open a project that received attachments.

Each attachment is UTF-8 plain text up to 256 KiB. Each project can transfer up to 256 attachments and 4 MiB of raw attachment text. A v2 bundle is limited to 128 MiB of combined manifest and JSONL bytes, with a 4 MiB manifest limit. Import requires a fresh destination or an exact retry with the same bundle and journal.
