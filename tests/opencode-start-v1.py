#!/usr/bin/env python3
"""Verify session-scoped OpenCode 1.19.6 startup context transport."""

import argparse
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock, Thread


HERE = Path(__file__).resolve().parent
LIVE = runpy.run_path(str(HERE / "opencode-live-v1.py"))
PACKET = '<memrova-context id="fixture">\nSynthetic startup evidence.\n</memrova-context>'
HANDOFF = "Confirm the synthetic OpenCode handoff"
NODE = "/tools/node"
MEMROVA_CLI = "/memrova/dist/apps/cli/index.js"


class FixtureModel(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_error(404)
            return
        request = json.loads(self.rfile.read(int(self.headers["content-length"])))
        with self.server.lock:
            self.server.requests.append(request)
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for delta, reason in [
            ({"role": "assistant", "content": "Synthetic startup reply."}, None),
            ({}, "stop"),
        ]:
            chunk = {
                "id": "chatcmpl-startup", "object": "chat.completion.chunk", "created": 0, "model": request["model"],
                "choices": [{"index": 0, "delta": delta, "finish_reason": reason}],
            }
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


def grant(work, session, enabled=True):
    approval = {
        "enabled": enabled, "sessionID": session["id"], "directory": session["directory"],
        "projectID": session["projectID"], "worktree": str(work / "project"), "packet": PACKET,
    }
    config = work / "approval.json"
    staging = config.with_suffix(".tmp")
    staging.write_text(json.dumps(approval))
    staging.replace(config)


def prompt(base, directory, session, text, model="fixture"):
    route = f"/session/{session['id']}/message"
    request = {
        "model": {"providerID": "fixture", "modelID": model},
        "parts": [{"type": "text", "text": text}],
    }
    response = LIVE["api"](base, directory, route, request)
    assert LIVE["visible"](response) == "Synthetic startup reply.", response
    messages = LIVE["api"](base, directory, route)
    assert [LIVE["visible"](message) for message in messages[-2:]] == [text, "Synthetic startup reply."], messages
    assert "memrova-context" not in json.dumps(messages), messages


def session(base, directory, title="Synthetic startup session"):
    return LIVE["api"](base, directory, "/session", {"title": title} if title else {})


def model_requests(native):
    requests = {}
    with native.lock:
        for request in native.requests:
            last = request["messages"][-1]
            assert last["role"] == "user", last
            text = last["content"]
            if isinstance(text, list):
                text = "".join(part["text"] for part in text if part["type"] == "text")
            key = (request["model"], text)
            assert key not in requests, key
            requests[key] = request["messages"]
    return requests


def system_packet(messages):
    carrying = [m for m in messages if "memrova-context" in str(m["content"])]
    if not carrying:
        return None
    assert len(carrying) == 1 and carrying[0]["role"] == "system", carrying
    first_user = next(i for i, message in enumerate(messages) if message["role"] == "user")
    assert messages.index(carrying[0]) < first_user, messages
    return carrying[0]["content"]


def examples(work, native):
    root = work / "project"
    foreign = work / "foreign"
    with LIVE["server"](work, "start") as base:
        assert LIVE["api"](base, root, "/mcp") == {}, "The fixture must have no MCP servers"
        selected = session(base, root, title=None)
        prompt(base, root, session(base, root), "startup-no-grant")
        grant(work, selected)
        prompt(base, root, selected, "startup-selected")
        LIVE["wait_for"]("the synthetic title request", lambda: any(r["model"] == "title" for r in native.requests))
        prompt(base, root, session(base, root), "startup-unrelated")
        prompt(base, foreign, session(base, foreign), "startup-foreign")
        prompt(base, root / "private", selected, "startup-routed-same-session")
        nested = session(base, root / "private")
        grant(work, {**nested, "directory": str(root)})
        prompt(base, root / "private", nested, "startup-directory-mismatch")
        denied = session(base, root)
        grant(work, denied, enabled=False)
        prompt(base, root, denied, "startup-denied")
        grant(work, selected)

    run = subprocess.run(
        ["/opencode", "run", "--format", "json", "--session", selected["id"],
         "--model", "fixture/fixture", "startupresume"],
        cwd=root, text=True, capture_output=True, timeout=20, check=True,
    )
    rows = [json.loads(line) for line in run.stdout.splitlines()]
    assert [row["part"]["text"] for row in rows if row["type"] == "text"] == ["Synthetic startup reply."], rows
    assert all(row["sessionID"] == selected["id"] for row in rows), rows

    os.environ["OPENCODE_PURE"] = "true"
    try:
        with LIVE["server"](work, "pure") as base:
            prompt(base, root, selected, "startup-pure")
    finally:
        del os.environ["OPENCODE_PURE"]

    requests = model_requests(native)
    assert set(requests) == {
        ("fixture", "startup-no-grant"), ("fixture", "startup-selected"), ("title", "startup-selected"),
        ("fixture", "startup-unrelated"), ("fixture", "startup-foreign"),
        ("fixture", "startup-routed-same-session"), ("fixture", "startup-directory-mismatch"),
        ("fixture", "startup-denied"), ("fixture", "startupresume"), ("fixture", "startup-pure"),
    }, list(requests)
    for (model, text), messages in requests.items():
        receives = model == "fixture" and text in {"startup-selected", "startup-routed-same-session", "startupresume"}
        packet = system_packet(messages)
        if receives:
            assert packet and PACKET in packet, packet
        else:
            assert packet is None, (model, text, packet)


def memrova_cli(work, *args):
    return [NODE, MEMROVA_CLI, *args, "--root", work / "project", "--home", work / "memrova", "--json"]


def memrova_command(work, *args):
    result = subprocess.run(memrova_cli(work, *args), cwd=work / "project", capture_output=True, text=True, timeout=15)
    assert result.returncode == 0, (args, result.stderr, result.stdout)
    return json.loads(result.stdout)


def memrova_daemon(work, attempt):
    return LIVE["child"](
        memrova_cli(work, "daemon", "--local", "--project", "demo", "--branch", "main"),
        work / f"memrova-daemon-{attempt}.log", cwd=work / "project",
    )


def memrova_registration(work, profile, action):
    return memrova_command(
        work, "integrations", action, "--source", "opencode", "--harness-version", LIVE["VERSION"],
        "--path", profile, "--startup-hook", "--context-model", "fixture/fixture",
    )


def memrova_examples(work, native):
    root = work / "project"
    foreign = work / "foreign"
    home = work / "memrova"
    profile = work / "home/.config/opencode"
    profile_config = profile / "opencode.json"
    config = json.loads(profile_config.read_text())
    config["$schema"] = "https://opencode.ai/config.json"
    profile_config.write_text(json.dumps(config, indent=2) + "\n")
    original_config = profile_config.read_bytes()
    plugin = profile / "plugins/memrova.js"
    subprocess.run(["git", "symbolic-ref", "HEAD", "refs/heads/main"], cwd=root, check=True)
    subprocess.run([NODE, work / "seed.mjs", home, HANDOFF], cwd=root, timeout=10, check=True)
    with LIVE["server"](work, "preinstall") as base:
        existing = session(base, root)
        prompt(base, root, existing, "memrova-preinstall")

    installed = memrova_registration(work, profile, "apply")
    assert installed["registered"] and installed["changed"] and plugin.is_file(), installed
    verified = memrova_registration(work, profile, "verify")
    assert verified["verified"], verified
    # Keep the installed configuration intact and exercise the plugin without MCP.
    os.environ["OPENCODE_CONFIG_CONTENT"] = json.dumps({"mcp": {"memrova": {"enabled": False}}})
    socket = home / "agent.sock"
    with memrova_daemon(work, 1) as collector:
        LIVE["wait_for"]("the Memrova socket", socket.exists, [collector])
        with LIVE["server"](work, "installed") as base:
            mcp = LIVE["api"](base, root, "/mcp")
            assert mcp.get("memrova", {}).get("status") == "disabled", mcp
            selected = session(base, root, title=None)
            prompt(base, root, selected, "memrova-approved")
            LIVE["wait_for"]("the synthetic title request", lambda: any(r["model"] == "title" for r in native.requests))
            prompt(base, root, existing, "memrova-existing")
            receipt = memrova_command(work, "inspect-context", "--local")["result"]
            assert receipt["origin"] == "hook" and receipt["delivery"] == "sent", receipt
            assert any(row["entity_id"] == "startup-fixture" for row in receipt["included"]), receipt
            prompt(base, root, session(base, root), "memrova-wrong-model", model="title")
            prompt(base, foreign, session(base, foreign), "memrova-foreign")
            nested = root / "private"
            prompt(base, nested, session(base, nested), "memrova-subdirectory")
            child = LIVE["api"](base, root, "/session", {"title": "Synthetic child", "parentID": selected["id"]})
            assert child["parentID"] == selected["id"], child
            prompt(base, root, child, "memrova-child")
            assert memrova_command(work, "inspect-context", "--local")["result"]["context_id"] == receipt["context_id"]
            collector.terminate()
            assert collector.wait(timeout=5) == 0
            prompt(base, root, selected, "memrova-offline")

    with memrova_daemon(work, 2) as collector:
        LIVE["wait_for"]("the restarted Memrova socket", socket.exists, [collector])
        removed = memrova_registration(work, profile, "uninstall")
        assert removed["changed"] and not plugin.exists(), removed
        assert json.loads(profile_config.read_bytes()) == json.loads(original_config), profile_config.read_text()
        assert memrova_command(work, "inspect-context", "--local")["result"]["context_id"] == receipt["context_id"]
        del os.environ["OPENCODE_CONFIG_CONTENT"]
        with LIVE["server"](work, "uninstalled") as base:
            assert LIVE["api"](base, root, "/mcp") == {}
            prompt(base, root, existing, "memrova-uninstalled")

    requests = model_requests(native)
    assert set(requests) == {
        ("fixture", "memrova-preinstall"), ("fixture", "memrova-approved"), ("title", "memrova-approved"),
        ("fixture", "memrova-existing"), ("title", "memrova-wrong-model"), ("fixture", "memrova-foreign"),
        ("fixture", "memrova-subdirectory"), ("fixture", "memrova-child"),
        ("fixture", "memrova-offline"), ("fixture", "memrova-uninstalled"),
    }, list(requests)
    for (model, text), messages in requests.items():
        packet = system_packet(messages)
        if model == "fixture" and text in {"memrova-approved", "memrova-existing"}:
            assert packet and HANDOFF in packet and "a" * 64 in packet, packet
            assert "</memrova-context>" in packet, packet
            if text == "memrova-existing":
                assert re.search(r'<memrova-context id="([^"]+)">', packet)[1] == receipt["context_id"]
        else:
            assert packet is None and HANDOFF not in json.dumps(messages), (model, text, messages)
        assert all(m["role"] != "tool" and not m.get("tool_calls") for m in messages), messages


def inside(work, memrova=False):
    binary = subprocess.check_output(["/opencode", "--version"], text=True).strip()
    assert binary == LIVE["VERSION"], binary
    with ThreadingHTTPServer(("127.0.0.1", 0), FixtureModel) as native:
        native.requests = []
        native.lock = Lock()
        thread = Thread(target=native.serve_forever, daemon=True)
        thread.start()
        try:
            LIVE["configure"](work, native.server_port)
            (memrova_examples if memrova else examples)(work, native)
        finally:
            native.shutdown()
    native_db = (work / LIVE["DB_RELATIVE_PATH"]).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(native_db, uri=True)) as db:
        for table in ("message", "part"):
            for marker in ("memrova-context", HANDOFF):
                assert db.execute(f"SELECT count(*) FROM {table} WHERE data LIKE ?", (f"%{marker}%",)).fetchone() == (0,)
    if memrova:
        print("OpenCode 1.19.6 received the registered Memrova startup context only in eligible model requests.")
    else:
        print("OpenCode 1.19.6 sent the startup packet as system context for one authorized session.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="official OpenCode v1.19.6 Linux x64 tar.gz")
    parser.add_argument("--memrova", action="store_true", help="exercise registration and the built Memrova plugin")
    parser.add_argument("--inside", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    os.umask(0o077)
    if args.inside:
        inside(args.archive, args.memrova)
        return
    with TemporaryDirectory(prefix="memrova-oc1-start-") as directory:
        work = Path(directory).resolve()
        LIVE["prepare"](work, args.archive)
        shutil.copyfile(__file__, work / "probe.py")
        shutil.copyfile(HERE / "opencode-live-v1.py", work / "opencode-live-v1.py")
        command = LIVE["opencode_sandbox"](work)
        probe = work / "home/.config/opencode/plugins/probe.js"
        if args.memrova:
            probe.unlink()
            shutil.copyfile(HERE / "opencode-start-v1-seed.mjs", work / "seed.mjs")
            repo = HERE.parent
            node = shutil.which("node")
            assert node and (repo / "dist/apps/cli/index.js").is_file(), "Build the Memrova CLI with Node.js available"
            command[-4:-4] = [
                "--ro-bind", Path(node).resolve(), NODE, "--setenv", "PATH", "/tools:/usr/bin",
                "--ro-bind", repo / "dist", "/memrova/dist", "--ro-bind", repo / "node_modules", "/memrova/node_modules",
                "--ro-bind", repo / "package.json", "/memrova/package.json", "--symlink", "usr/bin", "/bin",
            ]
            command.append("--memrova")
        else:
            shutil.copyfile(HERE / "opencode-start-v1-plugin.js", probe)
            command[-4:-4] = ["--setenv", "MEMROVA_TEST_STARTUP", work / "approval.json"]
        try:
            subprocess.run(command, timeout=90, check=True)
        except Exception:
            for log in sorted(work.glob("*.log")):
                print(f"{log.name}\n{log.read_text()}", file=sys.stderr)
            raise


if __name__ == "__main__":
    main()
