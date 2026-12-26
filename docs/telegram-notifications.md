# Telegram security notifications

Security notifications are off by default, including on servers that already use a Telegram bot for sign-in. Verify the owner's numeric Telegram ID before enabling them. Start the server with its existing HTTPS and web settings and add `--telegram-notifications`. Enter the bot token at the hidden prompt.

```sh
memrova server start --home /srv/memrova --web \
  --cert /private/tls/cert.pem --key /private/tls/key.pem \
  --url https://panel.example --telegram-owner 123456789 \
  --telegram-notifications
```

A programmatic server config uses `telegram.notifications: true` with the existing bot config. The owner ID must be a positive safe integer. For deployments using the CLI, restart without the flag to turn the alerts off. Telegram requires HTTPS and web and is unavailable with `--local`.

An alert counts successful owner API and panel sign-ins, including successful one-time link or Mini App sign-ins, and successful device pairings. Failed and replayed requests do not count. Issuing a credential and using an existing session do not count as another sign-in. The server groups events in a 10-second window and sends the totals in the configured owner's private chat. A delivery already in progress can delay the next window.

Each alert contains only fixed text and event counts. Telegram receives the configured chat ID for routing. The alert includes no names, network addresses, conversation content, URLs, credentials, or device identifiers.

Delivery runs in the background. A Bot API failure leaves sign-in and pairing available. The bot tries a recovery notice after 30 seconds. On repeated failure the delay doubles up to five minutes. The recovery notice can include new events. The server discards a failed batch because Telegram may have accepted it before the connection failed. Pending counts live in memory and disappear on restart. Keep server-side recovery access if using an exclusive Telegram sign-in mode. [Sign-in and offline recovery](client.md#sign-in-and-offline-recovery)

## Local verification

```sh
pnpm exec vitest run tests/telegram.test.ts tests/telegram-notifications.test.ts tests/server.test.ts
```

The tests use synthetic Telegram identities, local Fastify authentication, and a replacement Bot API transport. No request goes to Telegram. The grouped fixture produces one alert from four successful sign-ins and two successful claims. Other cases verify the default off state, sign-in and pairing during a pending send failure, delivery recovery, repeated failure backoff and cancellation at shutdown. Live delivery and Telegram WebView remain outside this check. Other product alerts are outside this notification scope.
