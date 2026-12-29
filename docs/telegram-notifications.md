# Telegram notifications

For a loopback-only server with a private panel, follow the [separate Telegram relay guide](telegram-relay.md). The HTTPS requirements below apply to the integrated sign-in bot.

Notifications are off by default, including on servers that already use a Telegram bot for sign-in. Verify the owner's numeric Telegram ID before enabling them. Start the server with its existing HTTPS and web settings and add `--telegram-notifications`. Enter the bot token at the hidden prompt.

```sh
memrova server start --home /srv/memrova --web \
  --cert /private/tls/cert.pem --key /private/tls/key.pem \
  --url https://panel.example --telegram-owner 123456789 \
  --telegram-notifications
```

A programmatic server config uses `telegram.notifications: true` with the existing bot config. The owner ID must be a positive safe integer. For deployments using the CLI, restart without the flag to turn the alerts off. Telegram requires HTTPS and web and is unavailable with `--local`.

An alert counts successful owner API and panel sign-ins, including successful one-time link or Mini App sign-ins, and successful device pairings. Failed and replayed requests do not count. Issuing a credential and using an existing session do not count as another sign-in. The server groups events in a 10-second window and sends the totals in the configured owner's private chat. A delivery already in progress can delay the next window.

The same opt-in checks for unresolved server-side conflicts and low free space, starting after one minute and repeating once per minute. Open conflicts are unresolved revision variants in the global database and registered projects. The storage warning uses the server's 16 MiB write reserve and checks space available to the process on the server home filesystem.

Health changes join the same 10-second group. A healthy first check is silent. The bot reports a changed conflict count, a transition below the storage reserve, and recovery once an available sample confirms it. An unchanged count or storage status is silent. If a check fails or exceeds its bounds, the bot reports that result as unavailable. A missing result cannot clear an alert.

Each conflict sample reads the global database and up to 16 projects. It inspects up to 1,001 indexed conflict rows per database. A project count above 16 or more than 1,000 historical conflict rows in any one database makes the complete count unavailable. The project reads use read-only connections with zero SQLite busy timeout. One filesystem capacity check runs independently of the database reads.

On Linux with SQLite 3.54.1, 100 warm synthetic samples across 17 databases with 1,000 conflict rows each took 5.4 ms at the median, 8.8 ms at p95, and 24.4 ms at the maximum. These timings describe one local fixture.

Device lag requires recurring evidence of device progress. The server records general last contact and acknowledgements for individual requested syncs. Those data support [requested sync status](device-sync.md), while device-lag notifications remain unavailable.

Each alert contains only fixed text, counts and status changes. Telegram receives the configured chat ID for routing. Names, network addresses, conversation content, URLs, credentials and device identifiers stay on the server.

Delivery runs in the background. A Bot API failure leaves sign-in and pairing available. The bot tries a recovery notice after 30 seconds. On repeated failure the delay doubles up to five minutes. The recovery notice can include new events. The server discards a failed batch because Telegram may have accepted it before the connection failed. Pending counts live in memory and disappear on restart. Keep server-side recovery access if using an exclusive Telegram sign-in mode. [Sign-in and offline recovery](client.md#sign-in-and-offline-recovery)

## Local verification

```sh
pnpm exec vitest run tests/telegram.test.ts tests/telegram-notifications.test.ts tests/telegram-health.test.ts tests/server.test.ts
```

The tests use synthetic Telegram identities, local Fastify authentication, and a replacement Bot API transport. The grouped fixtures cover four successful sign-ins and two successful claims, plus real unresolved revisions across two databases, resolution, the storage threshold, sampling limits, and notification shutdown. Delivery tests cover authentication and pairing during a send failure, delivery recovery, and repeated failure backoff. Live Bot API delivery and Telegram WebView require separate checks.
