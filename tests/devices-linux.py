"""Run exclusively inside tests/devices-linux.sh with a disposable Secret Service."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
import pexpect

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
    if benchmark:
        (profile / "projects" / "test").mkdir(parents=True)
    for home in (a, b):
        watcher = ["--source", "claude-code", "--profile", "sample", "--path", str(profile)]
        launch(home, "daemon", *shared, "--branch", "main", *(watcher if benchmark and home == a else []))
    source = run(a, "search", "JSONL", "--root", str(project))["result"][0]["id"]
    payload = dict(task_id="t", branch="main", goal="Export", done=["JSONL"], checks=[],
                   pending=[], failed_attempts=["buffer"], dirty_paths=["missing.ts"],
                   next="Check empty project", sources=[source])
    operation = dict(op_id="one", entity_id="t", base_rev=None, payload=payload)
    subprocess.run(cmd(a, "handoff", "save", "--root", str(project)), text=True,
                   input=json.dumps(operation), check=True, stdout=subprocess.DEVNULL)
    start = time.monotonic()
    while time.monotonic() - start < 15:
        result = run(b, "context", "--root", str(project))["result"]
        if result["state"] == "resume":
            assert "missing.ts" in result["text"] and "Check empty project" in result["text"]
            print("Two isolated CLI devices, Secret Service, sync and checkpoint verified.")
            break
        time.sleep(0.25)
    else:
        raise RuntimeError("No handoff received")
    if benchmark:
        subprocess.run(["node", "tests/device-latency.mjs", url, source], check=True, timeout=100)
finally:
    for proc in reversed(procs):
        proc.terminate()
        proc.wait(timeout=20)
