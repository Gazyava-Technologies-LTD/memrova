# Linux package lifecycle rehearsal

Run the rehearsal from a Linux x64 checkout with the Node and pnpm versions pinned by both revisions. The test also needs npm, Git, GNU tar and Bubblewrap with unprivileged user and network namespaces enabled. Use committed revisions so `git archive` builds a reproducible pair of source trees.

```sh
sh tests/lifecycle-linux.sh BASE_REV CANDIDATE_REV
```

The preparation step builds the CLI and panel from each frozen lockfile and creates two local npm tarballs. It prints each revision and archive SHA-256. npm fetches dependencies into a temporary cache during preparation. The lifecycle operations use npm's offline mode inside a network namespace with loopback traffic only. The temporary HOME, package prefix, profiles, server and credentials are synthetic.

1. Install the base tarball in a fresh prefix. Probe SQLite, FTS5, sqlite-vec and the native Linux x64 keyring addon. Initialize a server and device profile and sync one synthetic record.
2. Install the candidate at the same prefix. Verify the archive integrity and installed CLI, server, SDK and panel entry points. Search the existing record and add a second record. Both versions' SDKs make compatible requests across the revision boundary. Each phase checks HTTP 409 for an unsupported protocol.
3. Reinstall the base tarball over the candidate with the same profile. This is a package rollback between equal database schema versions. Verify both records and the existing device grant. In a separate database copy, raise `PRAGMA user_version` by one and verify that both binaries refuse migration and preserve its bytes.
4. Remove the package with npm. Confirm that the CLI is gone and the server catalogue, project database and device cache are byte-for-byte unchanged. Reinstall the candidate and verify both records again.

If `/usr/bin/gnome-keyring-daemon` is available, the rehearsal starts it on a fresh D-Bus and tests storing a synthetic device grant during the first phase and reading it after each package switch. The optional `LIFECYCLE_SECRET_SERVICE_ROOT` points to a disposable extracted GNOME Keyring runtime with `usr/bin/gnome-keyring-daemon` and any dependencies in `usr/lib/x86_64-linux-gnu`. Without a supported keyring daemon the test checks addon loading only.

## Optional profile collection check

Use this check with a candidate that supports [multiple profiles](sources.md) and a base that can query the same Local Only schema. Both packages must be able to read a source-linked Claude Code checkpoint.

```sh
LIFECYCLE_COLLECTORS=1 sh tests/lifecycle-linux.sh f392118 8e093a7
```

The candidate collects nine messages across four synthetic profiles and opens a private interval. The base runs without any collectors. It reads the saved messages and checkpoint while the test appends a private turn to each source. npm removal must preserve the Local Only database as well as both server databases and the paired device cache. After reinstall the candidate must exclude the intervening private turns, accept one new message per profile and keep exactly thirteen message revisions with an empty outbox.

Keep collection and historical imports disabled in older builds during rollback. This test checks how the newer collectors resume using their own privacy records. An older reader may have no knowledge of those records.

## Recorded run

Debian 13.7 x64, glibc 2.41, Node 24.22.3, pnpm 11.25.0, npm 11.19.1 and GNOME Keyring 48.0. Both packages report `0.1.0-alpha.0`. The archive hashes identify which build was installed. Both used SQLite 3.54.1, FTS5, sqlite-vec v0.1.9, catalogue and project schema 4, and protocol 1.

| Revision                                   | Local archive SHA-256                                              |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `c03a780fc9cd7a6a28da08a2c5a0ad28cb523388` | `7a0861e5b233372058420066a6d619e9ebaa0b75ee1dc5268e83da8b91814fc3` |
| `535ed9771fa9d1edebca66d2d725cd0b28d2c0d4` | `99cdde184ac04738214624859bb3716ff2acff049bd47b19895b0b5b74b59c37` |

Search returned one record at baseline and two after upgrade, rollback and reinstall. The isolated Secret Service returned the original grant at every step. An unsupported protocol returned HTTP 409 in all four phases. Both builds exited with code 1 when asked to migrate the disposable schema 5 copy, which retained its checksum. Package removal preserved the checksums of all three database files.

The rehearsal covers foreground startup from local npm archives and same-schema package rollback. A rollback across a schema change needs a verified pre-upgrade snapshot and a recovery plan for writes made after the snapshot. Installer-driven upgrades, OS service autostart, other operating systems and other architectures require separate acceptance. [Backup and recovery](operations.md) · [T16](testing.md)

## Rollback after a project schema change

The [installation matrix](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/.github/workflows/ci.yml) also builds revision `013a9e581f00c5e93ccdc4ed160deb1400e3a92b`, the last version before project attachments. To repeat the test, build that revision in a separate checkout with its frozen lockfile, run `pnpm build` and `pnpm build:web` there, then run `npm pack --ignore-scripts`. From the candidate checkout with dependencies installed, run the commands below. Use a trusted local archive you built yourself. Both builds have the same version string, so the test checks npm's SHA-512 integrity for each installation.

```sh
pnpm build
pnpm build:web
npm run check:install -- --schema4 /path/to/previous/memrova-0.1.0-alpha.0.tgz
```

The first candidate install populates a disposable npm cache. The [transition test](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/installed-rollback.mjs) makes all subsequent package changes in offline mode in the same consumer directory.

1. The earlier package initializes a catalogue and two projects at schema 4. It writes two synthetic messages and creates and verifies an encrypted snapshot.
2. Installing the candidate leaves all three databases on schema 4. Attaching two approved files upgrades only the selected project. After a second verified snapshot, the fixture deletes one message and writes an independent deletion journal.
3. Reinstalling the earlier package must reject migration of the upgraded project and verification and restoration of the mixed snapshot. All three original database files must retain their checksums. The earlier package restores the pre-upgrade snapshot to a fresh directory with the current journal.
4. Reinstalling the candidate restores the mixed snapshot to a second fresh directory. Both recoveries must pass SQLite integrity checks, retain the surviving message in full-text search and exclude the deleted message. Only the newer snapshot contains the retained attachment.

For an actual rollback, stop writers first. Preserve the upgraded storage and the latest verified snapshot separately. The current deletion journal keeps deleted records from reappearing. It cannot reconstruct new records in an older snapshot. Reconcile later writes before reopening the service. See [attachment compatibility](portable-attachments.md#attach-a-reviewed-file) and [recovery procedures](operations.md).
