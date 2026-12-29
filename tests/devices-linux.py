"""Run exclusively inside tests/devices-linux.sh with a disposable Secret Service."""
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
from select import select
import sqlite3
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
    if not select([proc.stdout], [], [], 30)[0]:
        raise RuntimeError(f"Timed out starting {args[0]}")
    line = proc.stdout.readline()
    if not line:
        raise RuntimeError(f"No startup reply from {args[0]} (status {proc.poll()})")
    return json.loads(line)


def stop(proc):
    proc.terminate()
    assert proc.wait(timeout=20) == 0
    procs.remove(proc)


def loopback_tls():
    cert, key = [str(base / name) for name in ("loopback.crt", "loopback.key")]
    subprocess.run([
        "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
        "-keyout", key, "-out", cert,
    ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
    os.environ["NODE_EXTRA_CA_CERTS"] = cert
    os.environ["SSL_CERT_FILE"] = cert
    return ["--host", "127.0.0.1", "--cert", cert, "--key", key]


def opencode_writer(db, foreign):
    db.executescript("""
        PRAGMA journal_mode=WAL;
        PRAGMA wal_autocheckpoint=0;
        CREATE TABLE migration(id TEXT PRIMARY KEY);
        INSERT INTO migration VALUES('20261220221803_clear_env_secret');
        CREATE TABLE session_v2(id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, version TEXT,
            parent_id TEXT, workspace_id TEXT, fork_session_id TEXT, fork_boundary TEXT, revert TEXT, time_created INTEGER);
        CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
            time_created INTEGER, data TEXT);
        CREATE TABLE session_part(message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
    """)
    for session, directory in (("approved", project), ("foreign", foreign)):
        db.execute("""INSERT INTO session_v2 (id, project_id, directory, version, time_created)
            VALUES (?, ?, ?, '2.6.7', 1)""", (f"ses_{session}", session, str(directory)))
    db.commit()

    def write(stage, prompt, answer, thought):
        session = "ses_foreign" if stage == "Foreign" else "ses_approved"
        stamp = time.time_ns() // 1_000_000 - (60_000 if stage == "Previous" else 0)
        seq = db.execute("SELECT count(*) FROM session_message WHERE session_id=?", (session,)).fetchone()[0]
        user = json.dumps({"text": prompt, "time": {"created": stamp}})
        assistant = json.dumps({"model": {"id": "fixture"}, "content": [],
                                "time": {"created": stamp, "completed": stamp}})
        with db:
            db.executemany("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)", [
                (f"msg_{stage}_user", session, "user", seq, stamp, user),
                (f"msg_{stage}_reply", session, "assistant", seq + 1, stamp, assistant),
            ])
            db.executemany("INSERT INTO session_part VALUES (?, ?, ?, ?, ?)", [
                (f"msg_{stage}_reply", session, index, kind, json.dumps({"type": kind, "text": text}))
                for index, (kind, text) in enumerate((("reasoning", thought), ("text", answer)))
            ])

    return write


def gemini_writer(profile, foreign):
    chats = profile / "tmp" / "demo" / "chats"
    chats.mkdir(parents=True)
    (profile / "projects.json").write_text(json.dumps({"projects": {str(project): "demo"}}))
    (chats.parent / ".project_root").write_text(str(project))

    def write(stage, prompt, answer, thought):
        outside = stage == "Foreign"
        transcript = chats / ("session-foreign.jsonl" if outside else "session-approved.jsonl")
        stamp = datetime.fromtimestamp(time.time() - (60 if stage == "Previous" else 0), timezone.utc)
        timestamp = stamp.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        entries = []
        if not transcript.exists():
            directory = foreign if outside else project
            entries.append(dict(sessionId="foreign-fixture" if outside else "approved-fixture",
                                projectHash=sha256(str(directory).encode()).hexdigest(),
                                startTime=timestamp, kind="main"))
        entries.extend([
            dict(id=f"{stage}-user", type="user", content=prompt, timestamp=timestamp),
            dict(id=f"{stage}-reply", type="gemini", timestamp=timestamp,
                 content=[{"text": answer}, {"text": thought, "thought": True}]),
        ])
        with transcript.open("a") as output:
            output.writelines(json.dumps(entry) + "\n" for entry in entries)

    return write


def live_revisions(path, source):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        return db.execute("""SELECT entity_id, revision, payload FROM sync_revisions
            WHERE stream='project:demo' AND kind='message' AND json_extract(payload,'$.source')=?
            ORDER BY entity_id, revision""", (source,)).fetchall()


def verify_live_delivery(db, native_db, gemini, foreign, other):
    sources = (
        {"source": "opencode", "profile": "oc-test", "path": str(native_db), "harness_version": "2.6.7"},
        {"source": "gemini-cli", "profile": "gemini-test", "path": str(gemini), "harness_version": "0.74.1"},
    )
    config = base / "live-sources.json"
    with os.fdopen(os.open(config, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8") as file:
        json.dump({"version": 1, "sources": sources}, file)
    assert config.stat().st_mode & 0o777 == 0o600
    writers = {
        "opencode": opencode_writer(db, foreign),
        "gemini-cli": gemini_writer(gemini, foreign),
    }
    expected = {}
    forbidden = set()

    def append(source, stage, deliver=False):
        name, profile = source["source"], source["profile"]
        prefix = "OpenCode" if name == "opencode" else "Gemini"
        secret = f"sk-{prefix}FixtureCanary789"
        prompt = prefix + stage + "Prompt"
        answer = prefix + stage + "Reply"
        thought = prefix + stage + "HiddenThought"
        forbidden.update((secret, thought))
        if deliver:
            expected[prompt] = (name, profile, prompt + " [REDACTED]")
            expected[answer] = (name, profile, answer)
        else:
            forbidden.update((prompt, answer))
        writers[name](stage, f"{prompt} {secret}" if deliver else prompt, answer, thought)
        return prompt, answer

    def start(*flags):
        status = launch(a, "daemon", "--project", "demo", "--root", str(project), "--branch", "main",
                        "--sources", str(config), *flags)
        assert status["collecting"]
        # Transcript clocks have millisecond resolution. Keep writes after the activation boundary.
        time.sleep(0.01)
        return procs[-1]

    def search(query):
        return run(b, "search", query, "--root", str(other))["result"]

    def receive(query):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            rows = search(query)
            if rows:
                row, = rows
                assert row["origin_type"] == "log"
                assert (row["source"], row["profile"], row["redacted_text"]) == expected[query]
                return row["id"]
            time.sleep(0.25)
        raise AssertionError(f"Device B did not receive {query}")

    for source in sources:
        append(source, "Previous")
    daemon = start()
    for source in sources:
        append(source, "Foreign")
        append(source, "Visible", deliver=True)
    first = {query: receive(query) for query in expected}

    # Keep one daemon running while only the OpenCode database becomes unreadable to its adapter.
    incompatible = "99999999999999_fixture_schema"
    with db:
        db.execute("INSERT INTO migration VALUES(?)", (incompatible,))
    deferred = append(sources[0], "Recovered", deliver=True)
    continuing = append(sources[1], "DuringFailure", deliver=True)
    before_restart = {query: receive(query) for query in continuing}
    for query in deferred:
        assert search(query) == [], query
    with db:
        db.execute("DELETE FROM migration WHERE id=?", (incompatible,))
    before_restart.update({query: receive(query) for query in deferred})
    assert daemon.poll() is None
    before_restart.update(first)
    stop(daemon)

    daemon = start("--private")
    for source in sources:
        append(source, "Private")
    stop(daemon)
    daemon = start()
    for source in sources:
        append(source, "Resumed", deliver=True)
    rows = {query: receive(query) for query in expected}
    assert {query: rows[query] for query in before_restart} == before_restart
    for query in sorted(forbidden):
        assert search(query) == [], query

    for source in sources:
        name, profile = source["source"], source["profile"]
        ids = sorted(row for query, row in rows.items() if expected[query][0] == name)
        assert len(ids) == 6
        history = live_revisions(Path(server) / "projects" / "demo.db", name)
        assert [(entity, revision) for entity, revision, _ in history] == [(entity, 1) for entity in ids]
        for _, _, payload in history:
            assert json.loads(payload)["profile"] == profile
            assert all(query not in payload for query in forbidden)
        assert live_revisions(Path(b) / "cache.db", name) == history
    assert run(a, "queue", "--project", "demo") == {"pending": 0, "rejected": 0, "conflicts": 0}
    assert run(b, "queue", "--project", "demo") == {"pending": 0, "rejected": 0, "conflicts": 0}
    stop(daemon)
    print("One daemon delivered OpenCode and Gemini CLI messages over TLS after an isolated source failure and restart.")


try:
    os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1"
    benchmark = os.environ.get("MEMROVA_BENCHMARK") == "1"
    tls = [] if benchmark else loopback_tls()
    assert interactive(server, ["server", "setup"], password)["created"]
    assert interactive(server, ["admin", "web", "mode", "password"], password)["mode"] == "password"
    offline = interactive(server, ["admin", "login-link", "--offline"], password)
    assert offline["expires_seconds"] == 60 and "#login=" in offline["url"]
    recovery = str(base / "recovery.key")
    mirror = base / "deletions.mrv"
    assert run(server, "backup", "keygen", "--key-file", recovery)["created"]
    url = launch(server, "server", "start", "--port", "0", "--key-file", recovery,
                 "--journal", str(mirror), *tls)["listening"]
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
    assert url.startswith("http://127.0.0.1:" if benchmark else "https://127.0.0.1:")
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
        idle = idle_sample(dict(zip(paths, [proc.pid for proc in procs], strict=True)))
        print(json.dumps(idle), flush=True)
        processes = idle["processes"]
        assert processes["server"]["rss_mean_kib"] * 1024 < 250_000_000
        for device in ("device_a", "device_b"):
            assert processes[device]["rss_mean_kib"] * 1024 < 100_000_000, device
            assert processes[device]["cpu_mean_pct_one_core"] < 1, device
    if not benchmark:
        stop(procs[1])
        foreign = base / "foreign-project"
        foreign.mkdir()
        native_db = base / "opencode.db"
        gemini = base / "gemini-profile"
        with closing(sqlite3.connect(native_db)) as db:
            verify_live_delivery(db, native_db, gemini, foreign, other)
            assert native_db.with_suffix(".db-wal").stat().st_size > 0
finally:
    for proc in reversed(procs):
        proc.terminate()
        proc.wait(timeout=20)
