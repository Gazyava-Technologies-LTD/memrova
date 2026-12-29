# Request a device sync

## Reconnect a revoked device

Stop that client's foreground daemon. Keep the existing device home and use the exact same server URL. With the old Secret Service entry available, request a new pairing code from the owner panel, then run

```sh
memrova setup --home "$DEVICE_HOME" --url "$SERVER_URL" --name laptop --replace-revoked
```

Enter the one-time code at the hidden prompt. The CLI serializes setup in this home. It requires the previous grant to receive HTTP 401 before claiming a new code. A working grant, another URL, a missing keychain entry or an unreachable server stops the operation. The CLI verifies that it can read the new credential before replacing `device.json`. The client cache and outbox stay on disk. Restart the daemon and check the queue, bindings and conflicts. The server sees a new device ID. Review any older pending edits and policies tied to the previous device.

After a failure between redemption and local activation, review the new grant in Devices and revoke it if unused. The old OS keychain entry may remain until removed through your keychain manager. With no access to the old keychain, protect the old cache and enroll a fresh home. A fresh home does not recover unsent changes.

## Request reconciliation

Open **Devices** in the owner panel. **Request sync** asks the selected daemon to reconcile its active bound project. The panel checks progress every 2.5 seconds while the request is pending. **Check request** loads the latest result after navigating away or returning to the panel. This action cannot select a new folder, change collection permissions, unpause a watcher or start a stopped service.

The server keeps one request per device. A pending request survives a server restart and is reused for five minutes. A disconnected daemon can pick it up after reconnecting during that period. After expiry the owner must request another run. Revocation prevents further delivery. Restoring a server backup invalidates the old grants and removes their pending requests.

An acknowledgement is specific to the named project and point in time. It records that the daemon reported a completed reconciliation and the server checked the final pull cursor. A concurrent change can require another round. Rejected operations and unresolved conflicts are shown separately. The daemon reports those counts. The server cannot inspect a remote disk. For an independent check, compare [sync reports](sync-report.md) on the devices and server.

You can also use the owner CLI. Both commands prompt for the owner password. Choose the ID from `memrova devices` and supply the same server URL for all three commands.

```sh
memrova devices sync DEVICE_ID --url https://panel.example
memrova devices sync-status DEVICE_ID --url https://panel.example
```

## Telegram

In the authorized owner's private chat, use `/sync` to queue a request for each authorized device. Use `/sync_status` to check the latest requests. Results are aggregate counts, including expired requests and acknowledgements with conflicts or rejected operations. A device without a request contributes to no count. No names, project IDs, folders or conversation text are sent. For more than 100 devices, request individual syncs in the panel. [Bot configuration](telegram-notifications.md)

## API

- Owner SDK methods `requestSync(deviceId)` and `getSyncRequest(deviceId)` use POST with no body and GET at `/v1/devices/{id}/sync`. GET returns null before the first request.
- The targeted SSE event is a wake-up hint. The daemon uses its regular polling fallback. It opts into commands using `x-memrova-sync-requests: 1` on GET `/v1/sync/pull` through `pullForSync`. Only a final page in a bound project can offer an ID through the `x-memrova-sync-request` header. Protocol 1 JSON stays compatible.
- After committing the final page and checking its outbox, the daemon uses `ackSync` at POST `/v1/sync/ack`. The server validates device identity, request, epoch, cursor, expiry and current stream position. An identical acknowledgement may be retried. Older clients that never acknowledge a request leave it pending until expiry.

## Local checks

Run the following on Linux with Chromium and an isolated Secret Service available.

```sh
pnpm build
pnpm build:web
pnpm exec vitest run tests/sync-request.test.ts tests/daemon-events.test.ts tests/server-stop.test.ts tests/telegram-notifications.test.ts
node tests/web-device-sync.mjs
sh tests/devices-linux.sh
```

These checks use synthetic records and a local replacement for the Bot API. A SQLite trigger forces a failed cursor transaction before a successful retry. The Linux test runs two CLI daemons with separate credentials on one host. The server shutdown regression keeps an unfinished HTTP request open alongside an unused preconnection.
