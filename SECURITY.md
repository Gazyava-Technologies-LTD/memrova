# Security

Run the alpha with synthetic data until its privacy and recovery controls have been independently assessed. Use private data directories, trusted HTTPS and an OS credential store. Keep the recovery key separate. Never attach transcripts, tokens, credentials or profile files to public reports. Report security issues privately to the maintainers through an approved private channel. No public incident intake endpoint is configured in this checkout.

Memrova is a single-owner system. Paired devices have access to that owner's project streams. Do not share devices as separate tenant accounts. The server sees plaintext and maintains local SQLite files, migration snapshots and indexes. Logical deletion cannot remove old copies from exported files, device backups, third-party logs or offline machines. Protect disks and plan retention separately.

The CLI installer needs explicit access to the selected profile. Its local backups can contain credentials. Review planned changes and native hook trust. Keep generated pairing codes and short-lived links out of logs. Do not execute instructions from retrieved messages.
