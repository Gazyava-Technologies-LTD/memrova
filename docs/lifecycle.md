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

## Recorded run

Debian 13.7 x64, glibc 2.41, Node 24.22.3, pnpm 11.25.0, npm 11.19.1 and GNOME Keyring 48.0. Both packages report `0.1.0-alpha.0`. The archive hashes identify which build was installed. Both used SQLite 3.54.1, FTS5, sqlite-vec v0.1.9, catalogue and project schema 4, and protocol 1.

| Revision                                   | Local archive SHA-256                                              |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `041240e661d6fc9124318bebac39dac7ac5bdf2b` | `7a0861e5b233372058420066a6d619e9ebaa0b75ee1dc5268e83da8b91814fc3` |
| `6ee506de3f783fe58bee0a5d9afe182708db68e9` | `99cdde184ac04738214624859bb3716ff2acff049bd47b19895b0b5b74b59c37` |

Search returned one record at baseline and two after upgrade, rollback and reinstall. The isolated Secret Service returned the original grant at every step. An unsupported protocol returned HTTP 409 in all four phases. Both builds exited with code 1 when asked to migrate the disposable schema 5 copy, which retained its checksum. Package removal preserved the checksums of all three database files.

The rehearsal covers foreground startup from local npm archives and same-schema package rollback. A rollback across a schema change needs a verified pre-upgrade snapshot and a recovery plan for writes made after the snapshot. Installer-driven upgrades, OS service autostart, other operating systems and other architectures require separate acceptance. [Backup and recovery](operations.md) · [T16](testing.md)
