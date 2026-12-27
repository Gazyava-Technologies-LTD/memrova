#!/usr/bin/env python3
"""Exercise the pinned OpenCode Linux binary with a local synthetic model."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep
from urllib.request import Request, urlopen


VERSION = "1.19.6"
ARCHIVE_SHA256 = "47734e08968b30cc22a0bffb6d9feeed76ad4aa743213a12122040392d09a057"
PROMPTS = ("opalcanary", "quartzcanary", "privatecanary", "foreigncanary")
HIDDEN = "reasoningcanary"
DB_RELATIVE_PATH = "home/.local/share/opencode/opencode.db"
TESTS = Path(__file__).resolve().parent


def answer(prompt):
    return f"Synthetic answer to {prompt}"


def wait_for(label, check, processes=()):
    deadline = monotonic() + 15
    while monotonic() < deadline:
        for process in processes:
            if process.poll() is not None:
                raise RuntimeError(f"Child exited with {process.returncode} while waiting for {label}")
        result = check()
        if result:
            return result
        sleep(0.05)
    raise TimeoutError(f"Timed out waiting for {label}")


@contextmanager
def child(command, log, **kwargs):
    with log.open("w") as output:
        process = subprocess.Popen(command, stdout=output, stderr=subprocess.STDOUT, **kwargs)
        try:
            yield process
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


def api(base, directory, route, payload=None):
    headers = {"x-opencode-directory": str(directory), "content-type": "application/json"}
    body = None if payload is None else json.dumps(payload).encode()
    with urlopen(Request(base + route, data=body, headers=headers), timeout=20) as result:
        return json.load(result)


class FixtureModel(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_error(404)
            return
        request = json.loads(self.rfile.read(int(self.headers["content-length"])))
        model = request["model"]
        if not request.get("stream") or model not in {"fixture", "title"}:
            self.send_error(400)
            return
        prompt = next((p for p in PROMPTS if p in json.dumps(request["messages"][-1])), None)
        if model == "fixture" and prompt is None:
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()

        def chunk(delta, reason=None):
            envelope = {
                "id": "chatcmpl-fixture", "object": "chat.completion.chunk", "created": 0, "model": model,
                "choices": [{"index": 0, "delta": delta, "finish_reason": reason}],
            }
            self.wfile.write(f"data: {json.dumps(envelope)}\n\n".encode())
            self.wfile.flush()

        chunk({"role": "assistant"})
        if model == "title":
            chunk({"content": "Synthetic session"})
        else:
            chunk({"reasoning_content": HIDDEN})
            chunk({"content": "Synthetic "})
            if prompt == PROMPTS[0]:
                wait_for("release of the simulated stream", (self.server.work / "release").exists)
            chunk({"content": f"answer to {prompt}"})
        chunk({}, "stop")
        self.wfile.write(b"data: [DONE]\n\n")


def configure(work, model_port):
    model = {
        "name": "Fixture", "limit": {"context": 8192, "output": 1024}, "reasoning": True,
    }
    config = {
        "autoupdate": False, "share": "disabled", "enabled_providers": ["fixture"],
        "model": "fixture/fixture", "small_model": "fixture/title",
        "provider": {
            "fixture": {
                "npm": "@ai-sdk/openai-compatible", "name": "Synthetic",
                "options": {"baseURL": f"http://127.0.0.1:{model_port}/v1"},
                "models": {"fixture": model, "title": model},
            },
        },
    }
    profile = work / "home/.config/opencode"
    (profile / "opencode.json").write_text(json.dumps(config))
    for project in ("project", "foreign"):
        directory = work / project
        subprocess.run(["git", "init", "-q", directory], check=True)
        subprocess.run(
            ["git", "-C", directory, "remote", "add", "origin", f"https://fixture.invalid/{project}.git"],
            check=True,
        )


@contextmanager
def server(work, run):
    log = work / f"opencode-{run}.log"
    command = ["/opencode", "serve", "--hostname", "127.0.0.1", "--port", "0"]
    with child(command, log, cwd=work / "project") as process:
        line = wait_for(
            "OpenCode loopback address",
            lambda: re.search(r"server listening on (http://127\.0\.0\.1:[1-9][0-9]*)", log.read_text()),
            [process],
        )
        yield line.group(1)


def events(work):
    log = work / "events.jsonl"
    if not log.exists():
        return []
    return [json.loads(line) for line in log.read_text().splitlines(keepends=True) if line.endswith("\n")]


def new_session(base, directory):
    session = api(base, directory, "/session", {"title": "Synthetic session"})
    assert session["directory"] == str(directory), session
    assert session["version"] == VERSION and session["id"].startswith("ses_"), session
    return session


def visible(message):
    return "\n".join(
        p["text"] for p in message["parts"]
        if p["type"] == "text" and not p.get("synthetic") and not p.get("ignored")
    )


def verify_turn(work, directory, session, prompt, messages):
    sid = session["id"]
    info_path = {"cwd": str(directory), "root": str(work / ("foreign" if directory == work / "foreign" else "project"))}
    user, reply = messages[-2:]
    ui, ai = user["info"], reply["info"]
    assert [ui["role"], ai["role"]] == ["user", "assistant"], messages
    assert ui["sessionID"] == ai["sessionID"] == sid and ai["parentID"] == ui["id"], messages
    assert ai["path"] == info_path and not ai.get("error"), ai
    assert ui["time"]["created"] <= ai["time"]["created"] <= ai["time"]["completed"], messages
    assert visible(user) == prompt and visible(reply) == answer(prompt), messages
    assert any(p["type"] == "reasoning" and p["text"] == HIDDEN for p in reply["parts"]), reply
    for message in (user, reply):
        ids = [p["id"] for p in message["parts"]]
        assert ids == sorted(set(ids)), ids
        assert all(p["messageID"] == message["info"]["id"] and p["sessionID"] == sid for p in message["parts"])

    def snapshot():
        for entry in reversed(events(work)):
            if entry["hook"] == "snapshot" and entry["info"]["id"] == sid:
                if entry["messages"] and entry["messages"][-1]["info"]["id"] == ai["id"]:
                    return entry
        return None

    snap = wait_for("plugin SDK snapshot after session.idle", snapshot)
    assert snap["directory"] == str(directory) and snap["info"]["projectID"] == session["projectID"], snap
    assert [(m["info"]["id"], visible(m)) for m in snap["messages"]] == [
        (m["info"]["id"], visible(m)) for m in messages
    ], snap

    records = [r for r in events(work) if r["directory"] == str(directory)]
    assert any(
        r["hook"] == "init" and r["projectID"] == session["projectID"] and r["worktree"] == info_path["root"]
        for r in records
    ), records
    signals = []
    for row in records:
        if row["hook"] == "chat.message" and row["output"]["message"]["id"] == ui["id"]:
            assert row["input"]["sessionID"] == sid and visible(row["output"]) == prompt, row
            signals.append("chat.message")
        elif row["hook"] == "event":
            event = row["event"]
            properties = event["properties"]
            if properties.get("sessionID") != sid:
                continue
            info = properties.get("info", {})
            part = properties.get("part", {})
            if event["type"] == "message.updated" and info.get("id") == ui["id"]:
                signals.append("user")
            elif event["type"] == "message.part.updated" and part.get("messageID") == ui["id"]:
                signals.append("user part")
            elif event["type"] == "message.part.updated" and part.get("messageID") == ai["id"]:
                if part["type"] == "text" and part.get("time", {}).get("end"):
                    signals.append("assistant text")
            elif event["type"] == "message.part.delta" and properties.get("messageID") == ai["id"]:
                signals.append("assistant delta")
            elif event["type"] == "message.updated" and info.get("id") == ai["id"] and info["time"].get("completed"):
                signals.append("assistant complete")
            elif event["type"] == "session.status":
                status = properties["status"]["type"]
                if status == "busy" and "user part" in signals:
                    signals.append("status busy")
                if status == "idle" and "assistant complete" in signals:
                    signals.append("status idle")
            elif event["type"] == "session.idle" and "assistant complete" in signals:
                signals.append("idle")
    ordered = [
        "chat.message", "user", "user part", "status busy", "assistant delta", "assistant text",
        "assistant complete", "status idle", "idle",
    ]
    assert all(step in signals for step in ordered), signals
    indices = [signals.index(step) for step in ordered]
    assert indices == sorted(indices), signals


def turn(base, work, directory, session, prompt, held=False):
    route = f"/session/{session['id']}/message"
    payload = {"model": {"providerID": "fixture", "modelID": "fixture"}, "parts": [{"type": "text", "text": prompt}]}
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(api, base, directory, route, payload)
        if held:
            def partial():
                return any(
                    r["hook"] == "event" and r["event"]["type"] == "message.part.delta"
                    and r["event"]["properties"].get("delta") == "Synthetic "
                    for r in events(work)
                )

            wait_for("the first text delta while the reply is still active", partial)
            pending = api(base, directory, route)[-1]["info"]
            assert pending["role"] == "assistant" and "completed" not in pending["time"], pending
            (work / "streaming").touch()
        result.result()
    messages = api(base, directory, route)
    verify_turn(work, directory, session, prompt, messages)
    return messages


def inside(work):
    assert subprocess.check_output(["/opencode", "--version"], text=True).strip() == VERSION
    with ThreadingHTTPServer(("127.0.0.1", 0), FixtureModel) as model:
        model.work = work
        thread = Thread(target=model.serve_forever, daemon=True)
        thread.start()
        configure(work, model.server_port)
        root = work / "project"
        with server(work, 1) as base:
            session = new_session(base, root)
            first = turn(base, work, root, session, PROMPTS[0], held=True)
            assert len(first) == 2, first
            (work / "approved-finished").touch()
            wait_for("the first approved turn to be checked", (work / "approved-checked").exists)
            hidden = root / "private"
            private_session = new_session(base, hidden)
            assert private_session["projectID"] == session["projectID"], private_session
            turn(base, work, hidden, private_session, PROMPTS[2])
            foreign = work / "foreign"
            other = new_session(base, foreign)
            assert other["projectID"] != session["projectID"], other
            turn(base, work, foreign, other, PROMPTS[3])
        (work / "first-finished").touch()
        wait_for("permission to start the next synthetic turn", (work / "continue").exists)
        with server(work, 2) as base:
            last = turn(base, work, root, session, PROMPTS[1])
            assert len(last) == 4, last
            assert [m["info"]["id"] for m in last[:2]] == [m["info"]["id"] for m in first], last
        model.shutdown()
    assert not [event for event in events(work) if event["hook"] == "error"]
    print("OpenCode 1.19.6 preserved the event and session snapshot contract across restart.")


def prepare(work, archive):
    with archive.open("rb") as source:
        assert hashlib.file_digest(source, "sha256").hexdigest() == ARCHIVE_SHA256, "Unexpected release archive SHA-256"
    with tarfile.open(archive, "r:gz") as packed:
        with packed.extractfile("opencode") as source, (work / "opencode").open("wb") as target:
            shutil.copyfileobj(source, target)
    (work / "opencode").chmod(0o700)
    profile = work / "home/.config/opencode"
    (profile / "node_modules").mkdir(parents=True)
    (profile / "plugins").mkdir()
    # This file plugin only imports node:fs. Satisfy the release's dependency
    # bootstrap check in the synthetic profile so it need not contact npm.
    (profile / "package-lock.json").write_text(json.dumps({
        "lockfileVersion": 3, "packages": {"": {"dependencies": {"@opencode-ai/plugin": VERSION}}},
    }))
    shutil.copyfile(TESTS / "opencode-live-v1-plugin.js", profile / "plugins/probe.js")
    shutil.copyfile(__file__, work / "probe.py")
    (work / DB_RELATIVE_PATH).parent.mkdir(parents=True)
    (work / "project/private").mkdir(parents=True)
    (work / "project/.memoryignore").write_text("private/\n")
    (work / "foreign").mkdir()


def opencode_sandbox(work):
    return [
        "bwrap", "--die-with-parent", "--unshare-all", "--clearenv", "--ro-bind", "/usr", "/usr",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev",
        "--tmpfs", "/tmp", "--bind", work, work, "--ro-bind", work / "opencode", "/opencode",
        "--setenv", "HOME", work / "home", "--setenv", "PATH", "/usr/bin",
        "--setenv", "OPENCODE_DISABLE_AUTOUPDATE", "true", "--setenv", "OPENCODE_DISABLE_MODELS_FETCH", "true",
        "--setenv", "OPENCODE_DISABLE_DEFAULT_PLUGINS", "true", "--setenv", "npm_config_offline", "true",
        "--setenv", "MEMROVA_TEST_EVENTS", work / "events.jsonl", "--chdir", work / "project",
        "/usr/bin/python3", work / "probe.py", "--inside", work,
    ]


def daemon(work, attempt):
    cli = TESTS.parent / "dist/apps/cli/index.js"
    assert cli.is_file(), "Build the Memrova CLI before running the live collector test"
    node = shutil.which("node")
    assert node, "The Memrova CLI test needs Node.js"
    command = [
        node, cli, "daemon", "--local", "--project", "fixture", "--profile", "fixture",
        "--source", "opencode", "--harness-version", VERSION, "--path", work / DB_RELATIVE_PATH,
        "--root", work / "project", "--home", work / "memrova", "--json",
    ]
    return child(
        command, work / f"daemon-{attempt}.log",
        env={"HOME": str(work / "home"), "PATH": os.defpath}, cwd=work / "project",
    )


def collected(work):
    db = (work / "memrova/local.db").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(db, uri=True)) as connection:
        return connection.execute(
            "SELECT id, conversation_id, seq, redacted_text FROM messages WHERE stream = ? ORDER BY seq",
            ("project:fixture",),
        ).fetchall()


def verify_collection(work, expected):
    rows = collected(work)
    if len(rows) < len(expected):
        return None
    assert [row[3] for row in rows] == expected, rows
    assert len({row[0] for row in rows}) == len(rows) and len({row[1] for row in rows}) == 1, rows
    assert [row[2] for row in rows] == sorted({row[2] for row in rows}), rows
    db = (work / "memrova/local.db").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(db, uri=True)) as connection:
        assert connection.execute("SELECT count(*) FROM outbox").fetchone() == (0,)
        for marker in (*PROMPTS[2:], HIDDEN):
            assert connection.execute(
                "SELECT count(*) FROM messages_fts WHERE messages_fts MATCH ?", (marker,),
            ).fetchone() == (0,), marker
        assert connection.execute(
            "SELECT count(*) FROM messages_fts WHERE messages_fts MATCH ?", (PROMPTS[0],),
        ).fetchone() == (2,)
    return rows


def run(work, archive, events_only):
    prepare(work, archive)
    command = opencode_sandbox(work)
    log = work / "native.log"
    first = [PROMPTS[0], answer(PROMPTS[0])]
    second = first + [PROMPTS[1], answer(PROMPTS[1])]
    if events_only:
        with child(command, log) as native:
            wait_for("the in-progress native turn", (work / "streaming").exists, [native])
            (work / "release").touch()
            wait_for("the first completed native turn", (work / "approved-finished").exists, [native])
            (work / "approved-checked").touch()
            wait_for("native turns in all directories", (work / "first-finished").exists, [native])
            (work / "continue").touch()
            assert native.wait(timeout=20) == 0
    else:
        with daemon(work, 1) as collector:
            wait_for("Memrova IPC before the OpenCode database exists", (work / "memrova/agent.sock").exists, [collector])
            assert not (work / DB_RELATIVE_PATH).exists()
            with child(command, log) as native:
                wait_for("the in-progress native turn", (work / "streaming").exists, [collector, native])
                partial = wait_for("the prompt during streaming", lambda: collected(work), [collector, native])
                assert [row[3] for row in partial] == first[:1], partial
                (work / "release").touch()
                wait_for("the first completed native turn", (work / "approved-finished").exists, [collector, native])
                saved = wait_for("the first approved turn", lambda: verify_collection(work, first), [collector, native])
                (work / "approved-checked").touch()
                wait_for("native turns in all directories", (work / "first-finished").exists, [collector, native])
                collector.terminate()
                assert collector.wait(timeout=5) == 0
                with daemon(work, 2) as restarted:
                    wait_for("restarted Memrova IPC", (work / "memrova/agent.sock").exists, [restarted, native])
                    assert verify_collection(work, first) == saved
                    (work / "continue").touch()
                    assert native.wait(timeout=20) == 0
                    rows = wait_for("the second approved turn", lambda: verify_collection(work, second), [restarted])
                    assert rows[:2] == saved, rows
        print("Memrova collected both approved turns once across restart and excluded reasoning and unapproved directories.")
    print(log.read_text().strip())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="official OpenCode v1.19.6 Linux x64 tar.gz")
    parser.add_argument("--events-only", action="store_true", help="check the native client without a Memrova build")
    parser.add_argument("--inside", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    os.umask(0o077)
    if args.inside:
        inside(args.archive)
        return
    with TemporaryDirectory(prefix="memrova-oc1-") as directory:
        work = Path(directory).resolve()
        try:
            run(work, args.archive, args.events_only)
        except Exception:
            for log in sorted(work.glob("*.log")):
                print(f"{log.name}\n{log.read_text()}", file=sys.stderr)
            raise


if __name__ == "__main__":
    main()
