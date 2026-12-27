"""Run exclusively inside tests/devices-linux.sh with a disposable Secret Service."""
import json
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
import pexpect
from urllib.request import Request, urlopen

assert os.environ.get("MEMROVA_DISPOSABLE_HOME") == os.environ["HOME"]
base = Path.home()
cli = str(Path("dist/apps/cli/index.js").resolve())
password = secrets.token_urlsafe(24)
server, a, b = [str(base / name) for name in ("server", "a", "b")]
project = base / "demo"
project.mkdir()
procs = []


def cmd(home, *args):
    return ["node", cli, *args, "--home", home, "--json"]


def interactive(home, args, value):
    child = pexpect.spawn("node", cmd(home, *args)[1:], encoding="utf-8", timeout=30)
    try:
        child.expect("One-time code" if args[0] == "setup" else "Owner password")
        child.sendline(value)
        child.expect(pexpect.EOF)
        clean = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", child.before)
        child.close()
        if child.exitstatus != 0:
            raise RuntimeError("Interactive operation failed: " + args[0])
        return json.loads(clean[clean.index("{"):].strip())
    finally:
        child.close(force=True)


def run(home, *args):
    return json.loads(subprocess.check_output(cmd(home, *args), timeout=30))


def launch(home, *args):
    proc = subprocess.Popen(cmd(home, *args), stdout=subprocess.PIPE, text=True)
    procs.append(proc)
    return json.loads(proc.stdout.readline())


try:
    assert interactive(server, ["server", "setup"], password)["created"]
    assert interactive(server, ["admin", "web", "mode", "password"], password)["mode"] == "password"
    offline = interactive(server, ["admin", "login-link", "--offline"], password)
    assert offline["expires_seconds"] == 60 and "#login=" in offline["url"]
    recovery = str(base / "recovery.key")
    mirror = base / "deletions.mrv"
    assert run(server, "backup", "keygen", "--key-file", recovery)["created"]
    url = launch(server, "server", "start", "--port", "0", "--key-file", recovery,
                 "--journal", str(mirror))["listening"]
    assert mirror.is_file() and mirror.stat().st_mode & 0o077 == 0
    interactive(server, ["projects", "add", "demo", "--url", url], password)
    for name, home in [("A", a), ("B", b)]:
        code = interactive(server, ["server", "pair", "--url", url], password)["code"]
        assert interactive(home, ["setup", "--url", url, "--name", name], code)["created"]
        assert not run(home, "setup", "--url", url, "--name", name)["created"]
    log = base / "synthetic.jsonl"
    log.write_text(json.dumps(dict(type="user", message={"content": "Export JSONL"},
        cwd=str(project), sessionId="one", uuid="m1", gitBranch="main",
        timestamp="2026-01-01T10:00:00.000Z")) + "\n")
    shared = ["--project", "demo", "--root", str(project)]
    private_log = base / "private.jsonl"
    private_log.write_text(log.read_text().replace("m1", "m2").replace("JSONL", "excluded"))
    private_import = ["import", *shared, "--source", "claude-code", "--profile", "sample",
                      "--path", str(private_log), "--consent"]
    assert run(a, *private_import, "--private")["excluded"] == 1
    assert run(a, *private_import)["excluded"] == 1
    assert run(a, "queue", "--project", "demo")["pending"] == 0
    report = run(a, "import", *shared, "--source", "claude-code", "--profile", "sample",
                 "--path", str(log), "--consent")
    assert report["added"] == 1
    assert run(a, "sync", "--project", "demo")["applied"] == 1
    assert run(b, "sync", "--project", "demo")["pending"] == 0
    benchmark = os.environ.get("MEMROVA_BENCHMARK") == "1"
    profile = base / "history"
    (profile / "projects" / "test").mkdir(parents=True)
    other = project if benchmark else base / "second-checkout"
    if not benchmark:
        other.mkdir()
        for directory in (project, other):
            subprocess.run(["git", "init", "-q", "-b", "main", str(directory)], check=True)
    for home in (a, b):
        watcher = ["--source", "claude-code", "--profile", "sample", "--path", str(profile)]
        if not benchmark:
            watcher.append("--auto-checkpoint")
        state = launch(home, "daemon", "--project", "demo", "--root", str(project if home == a else other),
                       "--branch", "main", *(watcher if home == a else []))
        assert state["automatic"] == (home == a and not benchmark)
    if not benchmark:
        (project / "export.ts").write_text("synthetic")
        current = datetime.now(timezone.utc).isoformat()
        def message(role, key, parent, content):
            return json.dumps(dict(type=role, message={"content": content}, parentUuid=parent,
                cwd=str(project), sessionId="fresh", uuid=key, gitBranch="main", timestamp=current)) + "\n"
        transcript = profile / "projects" / "test" / "session.jsonl"
        transcript.write_text(message("user", "u", None, "Implement export") +
                              message("assistant", "a", "u", "Use JSONL. Rejected buffering. Unit checks passed. Test empty project."))
        start = time.monotonic()
        while time.monotonic() - start < 15:
            if run(b, "context", "--root", str(other))["result"]["state"] == "resume":
                break
            time.sleep(0.25)
        event = json.dumps(dict(hook_event_name="SessionStart", cwd=str(other)))
        reply = subprocess.check_output(cmd(b, "hook", "--root", str(other)), text=True, input=event, timeout=10)
        packet = json.loads(reply)["hookSpecificOutput"]["additionalContext"]
        for field in ("Implement export", "JSONL", "Rejected buffering", "Unit checks passed",
                      "Test empty project", "export.ts", "missing", "automatic_recovery_unverified"):
            assert field in packet
        print("Watched Claude fixture reached the second checkout's SessionStart command without a manual checkpoint.")
    source = run(a, "search", "JSONL", "--root", str(project))["result"][0]["id"]
    payload = dict(task_id="t", branch="main", goal="Export", done=["JSONL"], checks=[],
                   pending=[], failed_attempts=["buffer"], dirty_paths=["missing.ts"],
                   next="Check empty project", sources=[source])
    operation = dict(op_id="one", entity_id="t", base_rev=None, payload=payload)
    subprocess.run(cmd(a, "handoff", "save", "--root", str(project)), text=True,
                   input=json.dumps(operation), check=True, stdout=subprocess.DEVNULL)
    start = time.monotonic()
    while time.monotonic() - start < 15:
        result = run(b, "context", "t", "--root", str(other))["result"]
        if result["state"] == "resume":
            assert "missing.ts" in result["text"] and "Check empty project" in result["text"]
            print("Two isolated CLI devices, Secret Service, sync and checkpoint verified.")
            break
        time.sleep(0.25)
    else:
        raise RuntimeError("No handoff received")
    def api(path, token=None, action="GET", body=None):
        headers = {"x-memrova-protocol": "1"}
        if token:
            headers["authorization"] = "Bearer " + token
        if body is not None:
            headers["content-type"] = "application/json"
        request = Request(url + path, headers=headers, method=action,
                          data=json.dumps(body).encode() if body is not None else None)
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    owner = api("/v1/login", action="POST", body={"password": password})["token"]
    devices = api("/v1/devices", owner)
    assert len(devices) == 2
    for index, device in enumerate(devices):
        endpoint = "/v1/devices/" + device["id"] + "/sync"
        queued = (interactive(server, ["devices", "sync", device["id"], "--url", url], password)
                  if index == 0 else api(endpoint, owner, "POST"))
        assert queued["state"] == "pending"
        started = time.monotonic()
        while time.monotonic() - started < 15:
            reported = api(endpoint, owner)
            if reported["state"] == "acknowledged":
                assert reported["id"] == queued["id"]
                assert reported["stream"] == "project:demo"
                assert reported["rejected"] == reported["conflicts"] == 0
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Daemon did not acknowledge a sync request")
        if index == 0:
            check = interactive(server, ["devices", "sync-status", device["id"], "--url", url], password)
            assert check["request"] == reported
    print("Both CLI daemons acknowledged the active project at the server cursor.")
    if benchmark:
        subprocess.run(["node", "tests/device-latency.mjs", url, source], check=True, timeout=100)
    if os.environ.get("MEMROVA_IDLE") == "1":
        from idle import await_indexing, idle_sample

        if not benchmark:
            fact = dict(entity_id="idle-format", op_id="idle-format", payload=dict(
                kind="decision", status="unverified", body="Export JSONL data",
                evidence=[{"message_id": source}]))
            subprocess.run(cmd(a, "memory", "add", "--root", str(project)), text=True,
                           input=json.dumps(fact), check=True, stdout=subprocess.DEVNULL)
        paths = {"server": Path(server) / "projects" / "demo.db",
                 "device_a": Path(a) / "cache.db", "device_b": Path(b) / "cache.db"}
        print(json.dumps({"idle_fixture": await_indexing(paths, url, password)}), flush=True)
        time.sleep(5)
        print(json.dumps(idle_sample(dict(zip(paths, [proc.pid for proc in procs], strict=True)))),
              flush=True)
finally:
    for proc in reversed(procs):
        proc.terminate()
        proc.wait(timeout=20)
