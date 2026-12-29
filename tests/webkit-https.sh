#!/bin/sh
# Keep the test CA and loopback listener inside a disposable Linux namespace.
set -eu
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' INT TERM HUP
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Memrova temporary test CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$work/ca.key" -out "$work/ca.crt" 2>"$work/openssl.log"
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=localhost' \
  -keyout "$work/server.key" -out "$work/server.csr" 2>>"$work/openssl.log"
printf '%s\n' 'subjectAltName=IP:127.0.0.1' 'basicConstraints=critical,CA:FALSE' \
  'extendedKeyUsage=serverAuth' >"$work/extensions"
openssl x509 -req -in "$work/server.csr" -CA "$work/ca.crt" -CAkey "$work/ca.key" \
  -CAcreateserial -days 1 -extfile "$work/extensions" -out "$work/server.crt"
openssl verify -CAfile "$work/ca.crt" -verify_ip 127.0.0.1 "$work/server.crt"
rm "$work/ca.key"
cache=${PLAYWRIGHT_BROWSERS_PATH:-${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright}
bwrap --die-with-parent --unshare-net --ro-bind / / --proc /proc --dev /dev --tmpfs /dev/shm \
  --bind "$work" "$work" --ro-bind "$work/ca.crt" /etc/ssl/certs/ca-certificates.crt \
  --setenv HOME "$work" --setenv TMPDIR "$work" --setenv XDG_CACHE_HOME "$work/cache" \
  --setenv XDG_CONFIG_HOME "$work/config" --setenv XDG_DATA_HOME "$work/data" \
  --setenv PLAYWRIGHT_BROWSERS_PATH "$cache" --setenv MEMROVA_TEST_BROWSER webkit \
  timeout -k 5s 90s node tests/web-session.mjs --https
