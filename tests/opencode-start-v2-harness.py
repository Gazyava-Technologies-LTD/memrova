"""Capture pre-dispatch OpenCode requests in an isolated loopback model fixture."""

import json
import os
import subprocess
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from runpy import run_path
import sys


LIVE = run_path('/opencode-live-v2.py')
WORK = LIVE['WORK']
PROJECT = LIVE['PROJECT']
FOREIGN = LIVE['FOREIGN']
PROFILE = Path(os.environ['XDG_CONFIG_HOME']) / 'opencode'
CONFIG = PROFILE / 'opencode.json'
PLUGIN = PROFILE / 'plugins/memrova/index.js'
GRANT = PROFILE / 'fixture-approval.json'
MEMROVA_HOME = WORK / 'memrova'
CLI = '/memrova/dist/apps/cli/index.js'
NATIVE_DB = Path.home() / '.local/share/opencode/opencode.db'
PROMPT = 'продолжай'
ANSWER = 'Fixed synthetic reply'
EVIDENCE = 'Synthetic startup evidence for OpenCode 2.6.7'
PACKET = f'<memrova-context id="startup-fixture">\n{EVIDENCE}\n</memrova-context>'


class Model(BaseHTTPRequestHandler):
    requests = []

    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == '/v1/chat/completions', self.path
        request = json.loads(self.rfile.read(int(self.headers['content-length'])))
        self.requests.append(request)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        base = {'id': 'chatcmpl-fixture', 'object': 'chat.completion.chunk', 'created': 1, 'model': request['model']}
        for delta, finish in [({'role': 'assistant', 'content': ANSWER}, None), ({}, 'stop')]:
            chunk = {**base, 'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}]}
            self.wfile.write(f'data: {json.dumps(chunk)}\n\n'.encode())
        self.wfile.write(b'data: [DONE]\n\n')


def configure(port):
    PROFILE.mkdir(parents=True, exist_ok=True)
    config = {
        '$schema': 'https://opencode.ai/config.json',
        'providers': {
            'fixture': {
                'name': 'Fixture',
                'package': '@opencode/ai/providers/openai-compatible',
                'settings': {'baseURL': f'http://127.0.0.1:{port}/v1'},
                'models': {'fixture': {'name': 'Fixture'}, 'other': {'name': 'Other Fixture'}},
            },
        },
    }
    CONFIG.write_text(json.dumps(config, indent=2) + '\n')


def text(content):
    if isinstance(content, str):
        return content
    return ''.join(part.get('text', '') for part in content if part.get('type') == 'text')


def create_session(api, directory=PROJECT, model='fixture', parent=None):
    location = {'location': {'directory': str(directory)}} if parent is None else {'parentID': parent['id']}
    return api('session', {
        'title': 'Synthetic startup fixture', **location,
        'model': {'providerID': 'fixture', 'id': model},
    })['data']


def turn(api, session, inject=False, packet=None):
    initial_count = len(Model.requests)
    prompt_id = LIVE['send_prompt'](api, session, PROMPT)

    def completed():
        current = LIVE['messages'](api, session)
        index = next((index for index, row in enumerate(current) if row['id'] == prompt_id), None)
        if index is None:
            return None
        return next((row for row in current[index + 1:] if row['type'] == 'assistant'
                     and row.get('time', {}).get('completed')), None)

    answer = LIVE['wait_for'](completed, 'the persisted synthetic reply')
    assert [part['text'] for part in answer['content'] if part['type'] == 'text'] == [ANSWER]
    requests = Model.requests[initial_count:]
    if session.get('parentID'):
        # A child completion can wake the parent, which uses the other fixture model.
        requests = [request for request in requests if request['model'] == session['model']['id']]
    request, = requests
    wire = [(row['role'], text(row['content'])) for row in request['messages']]
    user_index = max(index for index, (role, _) in enumerate(wire) if role == 'user')
    assert wire[user_index] == ('user', PROMPT), wire

    evidence = [(index, role, content) for index, (role, content) in enumerate(wire) if EVIDENCE in content]
    if inject:
        (index, role, content), = evidence
        assert index < user_index and role == 'system' and '<memrova-context id="' in content
        assert content.count(EVIDENCE) == 1
        if packet is not None:
            assert packet in content
    else:
        assert evidence == []

    history = LIVE['messages'](api, session)
    assert next(row for row in history if row['id'] == prompt_id)['text'] == PROMPT
    assert EVIDENCE not in json.dumps(history)
    for table in ('session_message', 'session_part'):
        assert LIVE['read_sql'](NATIVE_DB,
            f'SELECT count(*) FROM {table} WHERE session_id = ? AND instr(data, ?) > 0',
            (session['id'], EVIDENCE)) == [(0,)]


def probe_plugin(subdir):
    PLUGIN.parent.mkdir(parents=True)
    PLUGIN.write_bytes(Path('/fixture-plugin.js').read_bytes())
    assert 'plugins' not in json.loads(CONFIG.read_text())
    with LIVE['opencode_server']('plugin-probe') as api:
        session = create_session(api)
        turn(api, session)

        def approve(target):
            GRANT.write_text(json.dumps({'sessionID': target['id'], 'root': str(PROJECT), 'packet': PACKET}))

        approve(session)
        turn(api, session, inject=True, packet=PACKET)
        for directory, model in [(subdir, 'fixture'), (FOREIGN, 'fixture'), (PROJECT, 'other')]:
            outside = create_session(api, directory, model)
            approve(outside)
            turn(api, outside)
        parent = create_session(api, model='other')
        child = create_session(api, parent=parent)
        assert child['parentID'] == parent['id']
        approve(child)
        turn(api, child)

        rows = [json.loads(line) for line in (WORK / 'hook-lookups.jsonl').read_text().splitlines()]
        probe = next(row for row in rows if row['session']['id'] == session['id'])
        assert probe['location']['directory'] == str(PROJECT)
        assert probe['location']['project'] == {
            'id': session['projectID'], 'directory': str(PROJECT), 'canonical': str(PROJECT),
        }
        assert probe['session']['location']['directory'] == str(PROJECT)
        assert 'version' not in probe['session'] and 'version' not in api(f"session/{session['id']}")['data']
        assert LIVE['read_sql'](NATIVE_DB, 'SELECT version FROM session_v2 WHERE id = ?', (session['id'],)) == [('2.6.7',)]
    print('OpenCode loaded the global directory entry point and awaited its local context hook before model dispatch.')


def memrova(*args):
    return json.loads(subprocess.check_output([
        '/node', CLI, *args, '--home', MEMROVA_HOME, '--root', PROJECT, '--json',
    ], cwd=PROJECT, timeout=15, text=True))


@contextmanager
def daemon():
    command = [
        '/node', CLI, 'daemon', '--local', '--project', 'demo', '--root', PROJECT,
        '--branch', 'main', '--home', MEMROVA_HOME, '--json',
    ]
    with LIVE['child'](command, WORK / 'memrova-daemon.log') as process:
        def available():
            assert process.poll() is None
            return (MEMROVA_HOME / 'agent.sock').is_socket()

        LIVE['wait_for'](available, 'Memrova daemon')
        yield


def probe_memrova(subdir):
    def registration(action):
        return memrova('integrations', action, '--source', 'opencode', '--harness-version', '2.6.7',
                       '--path', PROFILE, '--startup-hook', '--context-model', 'fixture/fixture')

    original_config = CONFIG.read_bytes()
    subprocess.run(['/node', '/seed.mjs', MEMROVA_HOME], check=True, timeout=10)
    assert registration('apply')['changed'] is True
    assert registration('verify')['verified'] is True
    assert PLUGIN.is_file()
    assert 'plugins' not in json.loads(CONFIG.read_text())
    with daemon():
        with LIVE['opencode_server']('memrova-probe') as api:
            approved = create_session(api)
            turn(api, approved, inject=True)
            for directory, model in [(subdir, 'fixture'), (FOREIGN, 'fixture'), (PROJECT, 'other')]:
                turn(api, create_session(api, directory, model))
            parent = create_session(api, model='other')
            child = create_session(api, parent=parent)
            assert child['parentID'] == parent['id']
            turn(api, child)
        receipt = memrova('inspect-context', '--local')['result']
        assert receipt['origin'] == 'hook' and receipt['state'] == 'resume' and receipt['delivery'] == 'sent'

    with LIVE['opencode_server']('without-daemon') as api:
        turn(api, approved)

    assert registration('uninstall')['changed'] is True
    assert not PLUGIN.exists()
    assert CONFIG.read_bytes() == original_config
    with daemon():
        with LIVE['opencode_server']('uninstalled') as api:
            turn(api, approved)
    print('The registered Memrova plugin delivered local context only to the approved OpenCode root and model.')


def run():
    assert subprocess.check_output([LIVE['OPENCODE'], '--version'], text=True).strip() == 'opencode v2.6.7'
    for directory in (PROJECT, FOREIGN):
        LIVE['git_fixture'](directory)
    subdir = PROJECT / 'subdir'
    subdir.mkdir()
    with ThreadingHTTPServer(('127.0.0.1', 0), Model) as model:
        threading.Thread(target=model.serve_forever, daemon=True).start()
        try:
            configure(model.server_address[1])
            if sys.argv[1] == '--memrova':
                probe_memrova(subdir)
            else:
                probe_plugin(subdir)
        finally:
            model.shutdown()


run()
