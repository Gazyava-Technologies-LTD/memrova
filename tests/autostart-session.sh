#!/bin/bash
# Run from a disposable, unprivileged Linux account with its own delegated test cgroup.
set -euo pipefail
umask 077
cli=$(realpath "${1:?Pass the installed memrova CLI path}")
group="/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)"
if [[ $EUID = 0 || ! -x $cli || ! -w $group/cgroup.procs ||
      ! $group =~ ^/sys/fs/cgroup/([[:alnum:]_.@-]+/)*memrova-qa-[[:alnum:]_.-]+$ ]]; then
  echo 'Use a dedicated writable cgroup v2 named memrova-qa-* as a non-root test user.' >&2
  exit 2
fi
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir -m 700 "$scratch"/{run,units,home}
for unit in default.target basic.target sockets.target timers.target paths.target shutdown.target exit.target systemd-exit.service; do
  cp -L "/usr/lib/systemd/user/$unit" "$scratch/units/"
done

# No host session bus, user units, network or writable paths outside the test and its cgroup.
bwrap --die-with-parent --unshare-net --unshare-pid --ro-bind / / --bind "$group" "$group" \
  --tmpfs /run --dir /run/systemd/system --proc /proc --dev /dev --bind "$scratch" "$scratch" \
  --chdir "$scratch" env -i "PATH=$PATH" "HOME=$scratch/home" "TMPDIR=$scratch" \
  "XDG_RUNTIME_DIR=$scratch/run" "XDG_CONFIG_HOME=$scratch/home" \
  "SYSTEMD_UNIT_PATH=$scratch/home/systemd/user:$scratch/units" \
  /bin/bash -s -- "$cli" <<'SESSION'
set -euo pipefail
cli=$1
root="$PWD/sample project"
home="$PWD/data"
unit="$HOME/systemd/user/memrova.service"
mkdir -p "$root" "$(dirname "$unit")" fixture/projects/demo

configure() {
  "$cli" autostart "$1" --root "$root" --project demo --home "$home" --branch main --local \
    --path "$unit" --source claude-code --profile fixture --profile-path "$PWD/fixture" --json
}
command_json() {
  "$cli" "$@" --root "$root" --home "$home" --json
}
append_record() {
  node -e 'console.log(JSON.stringify({
    type: "user", uuid: process.argv[2], sessionId: "automatic", cwd: process.argv[1],
    gitBranch: "main", timestamp: new Date().toISOString(),
    message: { role: "user", content: process.argv[2] }
  }))' "$root" "$1" >> fixture/projects/demo/session.jsonl
}
start_manager() {
  local attempt
  timeout -k 2s 40s /usr/lib/systemd/systemd --user --log-target=console >>manager.log 2>&1 &
  manager=$!
  for attempt in {1..80}; do
    if [[ -S $XDG_RUNTIME_DIR/systemd/private ]] &&
      systemctl --user is-active --quiet default.target 2>/dev/null; then
      return
    fi
    sleep 0.1
  done
  echo 'Isolated user manager did not reach default.target' >&2
  exit 1
}
stop_manager() {
  systemctl --user exit
  wait "$manager"
  unset manager
}
trap 'if [[ -n ${manager:-} ]]; then systemctl --user exit || true; wait "$manager" || true; fi' EXIT
wait_for_collector() {
  local attempt
  for attempt in {1..60}; do
    if [[ -S $home/agent.sock ]] && command_json collectors --local > status.json &&
      node -e 'const s = require("./status.json")
        if (!s.local || s.stream !== "project:demo" || s.result.collectors[0]?.state !== "ready") process.exit(1)'
    then
      return
    fi
    sleep 0.1
  done
  echo 'Collector did not become ready' >&2
  exit 1
}

append_record beforeactivation
configure apply | grep -q '"changed":true'
configure verify | grep -q '"verified":true'
start_manager
systemctl --user enable memrova.service
systemctl --user is-enabled --quiet memrova.service
stop_manager
test -L "$HOME/systemd/user/default.target.wants/memrova.service"

for session in 1 2; do
  start_manager
  systemctl --user is-active --quiet memrova.service
  wait_for_collector
  if [[ $session = 1 ]]; then append_record autostartfixture; fi
  for attempt in {1..30}; do
    command_json search autostartfixture > result.json
    if node -e 'if (!require("./result.json").result.length) process.exit(1)'; then break; fi
    sleep 0.1
  done
  node -e 'const r = require("./result.json")
    if (!r.local || r.branch !== "main" || r.result.length !== 1 ||
        r.result[0].redacted_text !== "autostartfixture") process.exit(1)'
  command_json search beforeactivation > before.json
  node -e 'if (require("./before.json").result.length !== 0) process.exit(1)'
  echo "Session $session reached default.target with exactly one new record."
  if [[ $session = 2 ]]; then
    systemctl --user disable --now memrova.service
    test ! -S "$home/agent.sock"
    configure uninstall | grep -q '"changed":true'
    test ! -e "$unit"
    sha256sum "$home/local.db" > state.sum
  fi
  stop_manager
done
start_manager
if systemctl --user is-active --quiet memrova.service; then exit 1; fi
test ! -S "$home/agent.sock"
sha256sum --status -c state.sum
stop_manager
echo 'No activation after uninstall. Local Only database preserved.'
SESSION
