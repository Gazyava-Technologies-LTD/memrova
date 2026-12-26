#!/bin/sh
# Requires Linux, dbus-run-session, gnome-keyring-daemon and Python pexpect.
set -eu
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT
export HOME="$sandbox" MEMROVA_DISPOSABLE_HOME="$sandbox"
export XDG_RUNTIME_DIR="$HOME/run" XDG_DATA_HOME="$HOME/data" XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
unset GNOME_KEYRING_CONTROL
dbus-run-session -- sh -ec '
  head -c 36 /dev/urandom | base64 | gnome-keyring-daemon --unlock --components=secrets > /dev/null
  python3 tests/devices-linux.py
'
