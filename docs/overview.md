# How Memrova works

Memrova keeps project history for one owner across several devices. A developer can start an export in one agent and resume it in another. Git carries the code. Memrova carries the decision, the evidence for it, the next check and a warning about missing edits.

## Architecture

1. **Select the input.** Register a profile and a checkout explicitly. The [collector](sources.md) follows supported history formats, applies exclusions and stores accepted records and their sync state in a local SQLite database. A profile registration alone does not start collection.
2. **Synchronize.** In paired mode the device sends queued revisions to a single-owner server. The server stores global and per-project data in SQLite. Conflicting revisions remain available for resolution. The [sync report](sync-report.md) compares what each participant actually has. [Local Only](local-only.md) keeps Memrova traffic on the device.
3. **Resume.** A supported startup hook asks the local daemon for context matching the checkout and branch. The receiver can inspect source references and missing-file warnings. A user or model can also ask for context through MCP. [Inspector](inspect-context.md) records delivery, while the receiving agent decides what to do next.
4. **Review and recover.** Open the [owner panel](panel.md) to review history, devices, conflicts and backups. The optional [Telegram relay](telegram-relay.md) reports counts over a private chat. Keep a verified [backup and deletion journal](operations.md) outside the server.

The server can read synchronized records. Devices belong to the same owner. An external model may receive context through its client even in Local Only mode. Review [security boundaries](../SECURITY.md) before connecting any profile.

## Roadmap

This is a development alpha. [Live trials](acceptance-recheck.md#live-task-transfer) covered Claude Code and Codex in both directions using two profiles on one physical computer and a remote server. [Other integrations](discovery.md#compatibility-matrix) have different levels of support.

| Open check | Evidence still needed |
| --- | --- |
| Panel | A physical phone, installed PWA and a full accessibility review. [Trusted HTTPS in WebKit](panel.md#browser-checks) passed on Linux. |
| Telegram | Sign in through a real Mini App and a one-use link over trusted HTTPS. Private chat commands and a sign-in alert have already been received. |
| Installation | Desktop login, Windows and macOS background services, and cross-platform upgrades and rollbacks. [Package installation](acceptance.md#package-installation) passed on five configurations. |
| Performance | A minimum-spec host including the OS, client-side vector transfer and wide-area network measurements. |

See the [acceptance matrix](acceptance-recheck.md#matrix), [development guide](../CONTRIBUTING.md) and [change log](../CHANGELOG.md). The [original architecture](../ARCHITECTURE.md) and [milestones](../ROADMAP.md) are design documents in Russian. Their target features can extend beyond the current build.
