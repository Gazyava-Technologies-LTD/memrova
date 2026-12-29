#!/bin/sh
# Optional system-level test. Run only from a trusted build accessible to a dynamic user.
set -eu
node=${1:-$(command -v node)}
cli=${2:-"$PWD/dist/apps/cli/index.js"}
test -x "$node" && test -f "$cli" || exit 1
umask 077
fixture=$(mktemp /run/memrova-telegram-test.XXXXXXXX)
trap 'rm -f -- "$fixture"' EXIT
printf 'MEMROVA_TELEGRAM_BOT_TOKEN=123:%s\nMEMROVA_TELEGRAM_OWNER_ID=321\n' \
  "$(cat /proc/sys/kernel/random/uuid)" > "$fixture"
unit=memrova-telegram-test-$$
result=$(systemd-run --quiet --collect --wait --pipe --unit="$unit" \
  -p DynamicUser=yes -p PrivateNetwork=yes -p NoNewPrivileges=yes -p ProtectSystem=strict \
  -p 'InaccessiblePaths=-/etc/memrova -/var/lib/memrova' -p MemoryMax=160M -p TasksMax=32 -p CPUQuota=15% \
  -p "LoadCredential=telegram.env:$fixture" \
  "$node" "$cli" telegram check --telegram-file "/run/credentials/$unit.service/telegram.env" --json)
test "$result" = '{"configured":true,"notifications":false}'
echo 'The isolated service accepted its synthetic systemd credential.'
