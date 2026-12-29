# Telegram for a private server

The optional Linux relay polls Telegram over HTTPS and connects to Memrova on a Unix socket. It opens no inbound port. Keep the existing private panel address and password. The relay cannot issue a sign-in ticket or launch a Mini App. See [integrated Telegram sign-in](telegram-notifications.md) if you operate a separate HTTPS panel. Local Only excludes both bot modes.

## Configure a dedicated bot

Create a separate bot with [BotFather](https://core.telegram.org/bots/features#botfather). Use only one consumer. The relay checks the bot identity and refuses to replace an existing webhook. [Telegram polling](https://core.telegram.org/bots/api#getupdates) receives messages intended for this bot. Keep it out of groups and use it only in your personal chat.

On the Linux host, keep the credential outside the checkout, data home, backups and exports. For a fresh install only, create a root-owned directory and file. The examples below assume a root shell, the supplied [template](../examples/systemd/telegram.env.example) and a private installation of Node 24.22.3. Never overwrite an existing credential with the blank template.

```sh
install -d -m 0700 /etc/memrova
test -e /etc/memrova/telegram.env || install -m 0600 examples/systemd/telegram.env.example /etc/memrova/telegram.env
```

Edit the file on the server. Enter values after the equals signs, without quotes or shell commands. Use your own positive numeric Telegram **user** ID. A bot ID, group ID or username cannot establish ownership. No incoming message can register a new owner.

```ini
MEMROVA_TELEGRAM_BOT_TOKEN=
MEMROVA_TELEGRAM_OWNER_ID=
MEMROVA_TELEGRAM_NOTIFICATIONS=false
```

`memrova telegram check --telegram-file /etc/memrova/telegram.env` validates the private file offline and prints only configuration status. The original file must have a single link, be owned by the reader and have no group or other permissions. Do not source it, pass its contents as arguments or use it as an EnvironmentFile. The [systemd credentials facility](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#Credentials) supplies a copy to the isolated process. The original is plaintext. Protect the host and rotate the key in BotFather if exposed.

On Linux, [systemd may grant the dynamic service user access through an ACL](https://github.com/systemd/systemd/issues/29435). On systemd 259 we observed a root-owned 0440 copy under a root-owned 0550 service directory. The relay accepts those modes only for the canonical `telegram.env` under its systemd-provided `/run/credentials/<unit>.service` path, both owned by root with group root. Keep the original file at 0600.

## Run with systemd

The [server drop-in](../examples/systemd/telegram-bridge.conf) gives the existing `memrova.service` a private runtime directory. The [relay unit](../examples/systemd/memrova-telegram.service) assumes a dedicated server user and group called `memrova`, an installed application in `/opt/memrova/app` and Node at `/opt/memrova/bin/node`. Adjust these paths before installation. The dynamic relay account receives only the supplementary group needed to reach the socket. Keep the runtime directory at 0750 and the server data at 0700. Reserve the entire group for Memrova. Members can initiate backups and sync through this socket.

1. With the server stopped for a planned update, install the drop-in at `/etc/systemd/system/memrova.service.d/telegram-bridge.conf` and the relay unit at `/etc/systemd/system/memrova-telegram.service`. Both definitions contain no credentials.
2. Reload the unit definitions with `systemctl daemon-reload`. Start `memrova.service`. Verify its existing listener, health and state. Run `memrova telegram check --telegram-bridge /run/memrova-bridge` as the server user. This checks only the local socket.
3. After saving and validating the credential, run `systemctl restart memrova-telegram.service`. Confirm `systemctl is-active memrova-telegram.service` and send `/status` in the owner's private chat. A local configuration check alone cannot confirm bot delivery.
4. To rotate credentials or change the notifications setting, edit the private file and restart just the relay. To pause all bot traffic, run `systemctl stop memrova-telegram.service`. No change to the server's IP policy is required.

For a manual deployment use `server start --telegram-bridge DIR` on the server and `telegram run --telegram-file FILE --telegram-bridge DIR` in the relay process. Create DIR under a trusted runtime path with the server as owner and a dedicated shared group. The public HTTP server exposes no relay routes.

## Confirm delivery

The preflight can skip startup even when the start command exits successfully. Check the service state and the current invocation. The relay logs only changes in polling and reply status. Commands, IDs, response bodies and credentials stay out of these markers.

```sh
unit=memrova-telegram.service
systemctl is-active "$unit"
invocation=$(systemctl show "$unit" -p InvocationID --value)
test -n "$invocation" && journalctl -u "$unit" "_SYSTEMD_INVOCATION_ID=$invocation" --no-pager -o cat | grep '^Memrova Telegram '
```

`poll_ok` follows a successful update request, which can take about 20 seconds. `reply_ok` confirms Telegram accepted an owner reply. Look for `poll_failed` and `reply_failed` on loss of contact. The relay retries polling after 30 seconds. A reply is only confirmed end to end when the owner sees it. Check `/status`, then `/settings`. If notifications are on, sign in to the panel in a separate window and check for the grouped sign-in counter.

## What crosses the boundary

| Command | Owner receives |
|---|---|
| `/start`, `/help`, `/settings` | Command list and notification state |
| `/status`, `/devices`, `/projects`, `/stats` | Reachability and counts. Statistics cover the global archive. |
| `/backup` | A server-side backup request result. Confirm completion in the panel. |
| `/sync`, `/sync_status` | A request for each authorized device or aggregate progress. Each device covers its active project. |

Commands are accepted only from the configured sender in the matching private chat within a minute. Text search, answers, conversation contents, project names, credentials and archive downloads are unavailable. Optional notifications report sign-in and pairing totals since the last sample, unresolved conflicts and the disk reserve. The relay polls counters every ten seconds and the server caches health for up to one minute. Counts are best effort and reset on process restart. A disconnected bot cannot provide durable incident records.

For a local test with synthetic identities, run `pnpm build`, `node tests/telegram-cli.mjs` and `pnpm exec vitest run tests/telegram-relay.test.ts`. The test replaces the Telegram API transport and exercises the real socket on POSIX.

On a disposable Linux host with systemd, run `sh tests/telegram-systemd.sh /absolute/path/to/node /absolute/path/to/dist/apps/cli/index.js` as root against a trusted build accessible to a dynamic user. It runs a transient service with a synthetic credential and a private network namespace. The check never contacts Telegram.
