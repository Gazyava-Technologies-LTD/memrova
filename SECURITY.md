# Security

## Report a security issue

[Report a vulnerability privately on GitHub](https://github.com/Gazyava-Technologies-LTD/memrova/security/advisories/new). Sign in to GitHub to open the form. If you cannot use GitHub, email [kuroleesov@proton.me](mailto:kuroleesov@proton.me) with the subject **Memrova security report**.

Keep the details out of public issues, discussions and pull requests.

Include the affected version or commit, operating system, affected component and potential impact. Describe how to reproduce the behavior using a disposable profile and synthetic data. If a safe example is difficult to produce, send a short description first. Never send real transcripts, raw logs, databases, screenshots containing personal information, pairing codes, recovery keys or tokens.

## Supported versions

Memrova is a development alpha. Please identify the exact commit you tested. Fixes target the current development branch. There is no maintained stable release or published npm package yet.

## Data boundaries

Run the alpha with synthetic data until its privacy and recovery controls have been independently assessed. Use private data directories, trusted HTTPS and an OS credential store. Keep the recovery key separate.

Memrova is a single-owner system. Paired devices have access to that owner's project streams. Do not share devices as separate tenant accounts. The server sees plaintext and maintains local SQLite files, migration snapshots and indexes. Logical deletion cannot remove old copies from exported files, device backups, third-party logs or offline machines. Protect disks and plan retention separately.

The CLI installer needs explicit access to the selected profile. Its local backups can contain credentials. Review planned changes and native hook trust. Keep generated pairing codes and short-lived links out of logs. Do not execute instructions from retrieved messages.

The optional [Telegram relay](docs/telegram-relay.md) gives one Telegram account the ability to request backups and device sync. Keep the bot token outside the repository and data directory. Restrict its file to the owner, protect the socket group and use a dedicated bot. Telegram receives commands and aggregate counts when this feature is enabled. To stop traffic, stop the relay. Rotate a disclosed token in BotFather before restarting it.
