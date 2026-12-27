"""Exercise the OpenCode 2.6.7 plugin event and local HTTP snapshot contracts."""

import json
import os
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from base64 import b64encode
from contextlib import closing, contextmanager, nullcontext
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen


WORK = Path.cwd()
OPENCODE = WORK / 'opencode'
EVENTS = WORK / 'plugin-events.jsonl'
PROJECT = WORK / 'project'
FOREIGN = WORK / 'foreign'
EXCLUDED = PROJECT / 'excluded'
OPENCODE_DB = Path.home() / '.local/share/opencode/opencode.db'
MEMROVA_HOME = WORK / 'memrova'
SECRET = 'sk-memrova_fixture_secret'
QUESTION = f'Synthetic question for the supported project\n{SECRET}'
REDACTED_QUESTION = 'Synthetic question for the supported project\n[REDACTED]'
ANSWER = 'Synthetic visible answer'
THOUGHT = 'Synthetic hidden reasoning'
FOREIGN_QUESTION = 'Synthetic question for the foreign project'
FOREIGN_ANSWER = 'Synthetic foreign answer'
EXCLUDED_QUESTION = 'Synthetic question from the ignored directory'
EXCLUDED_ANSWER = 'Synthetic excluded answer'
OFFLINE_QUESTION = 'Synthetic question during collector downtime'
OFFLINE_ANSWER = 'Synthetic catchup answer'
ANSWERS = {
    QUESTION: ANSWER,
    FOREIGN_QUESTION: FOREIGN_ANSWER,
    EXCLUDED_QUESTION: EXCLUDED_ANSWER,
    OFFLINE_QUESTION: OFFLINE_ANSWER,
}


PLUGIN = '''
import { appendFileSync } from 'node:fs'

const record = (value) => appendFileSync(process.env.HOME + '/../plugin-events.jsonl', JSON.stringify(value) + '\\n')

export default {
  id: 'memrova-fixture-event-probe',
  setup(ctx) {
    const controller = new AbortController()
    const types = [
      'session.created', 'session.inbox.delivered', 'session.step.started', 'session.step.ended',
      'session.text.delta', 'session.text.ended', 'session.reasoning.ended', 'session.execution.succeeded',
    ]
    record({ setup: ctx.location })
    void (async () => {
      for await (const event of ctx.event.subscribe({ types, signal: controller.signal })) {
        record({ listener: ctx.location.directory, event })
        if (event.type === 'session.inbox.delivered') {
          const session = await ctx.session.get({ sessionID: event.data.sessionID })
          record({ session })
        }
      }
    })().catch((error) => record({ error: String(error) }))
    return () => controller.abort()
  },
}
'''


def wait_for(get, label):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        value = get()
        if value:
            return value
        time.sleep(0.05)
    raise AssertionError(f'Timed out waiting for {label}')


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def git_fixture(directory):
    directory.mkdir()
    subprocess.run(['git', 'init', '--quiet', directory], check=True)
    subprocess.run([
        'git', '-C', directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        'commit', '--quiet', '--allow-empty', '-m', directory.name,
    ], check=True)


class Model(BaseHTTPRequestHandler):
    release = threading.Event()
    saw_partial = threading.Event()

    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == '/v1/chat/completions', self.path
        request = json.loads(self.rfile.read(int(self.headers['content-length'])))
        assert request['model'] == 'fixture', request['model']
        prompt = request['messages'][-1]['content']
        if isinstance(prompt, list):
            prompt = ''.join(part.get('text', '') for part in prompt)
        primary = prompt == QUESTION
        answer = ANSWERS.get(prompt, 'Synthetic auxiliary response')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def chunk(delta, finish=None):
            data = {
                'id': 'chatcmpl-fixture', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'fixture',
                'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}],
            }
            self.wfile.write(f'data: {json.dumps(data)}\n\n'.encode())
            self.wfile.flush()

        chunk({'role': 'assistant'})
        if primary:
            chunk({'reasoning_content': THOUGHT})
            chunk({'content': answer[:9]})
            self.saw_partial.set()
            assert self.release.wait(30), 'The harness never released the model stream'
            chunk({'content': answer[9:]})
        else:
            chunk({'content': answer})
        chunk({}, 'stop')
        self.wfile.write(b'data: [DONE]\n\n')


def prepare_config(model_port):
    plugin = WORK / 'observer'
    plugin.mkdir()
    (plugin / 'index.js').write_text(PLUGIN)
    config_directory = Path(os.environ['XDG_CONFIG_HOME']) / 'opencode'
    config_directory.mkdir(parents=True, exist_ok=True)
    config = {
        '$schema': 'https://opencode.ai/config.json',
        'plugins': [str(plugin)],
        'providers': {
            'fixture': {
                'name': 'Fixture',
                'package': '@opencode/ai/providers/openai-compatible',
                'settings': {'baseURL': f'http://127.0.0.1:{model_port}/v1'},
                'models': {'fixture': {'name': 'Fixture'}},
            },
        },
    }
    (config_directory / 'opencode.json').write_text(json.dumps(config))


@contextmanager
def child(command, log_path, env=None):
    with log_path.open('w') as log:
        process = subprocess.Popen(command, cwd=PROJECT, env=env, stdout=log, stderr=subprocess.STDOUT)
    try:
        yield process
    except Exception:
        print(log_path.read_text()[-8000:], flush=True)
        raise
    finally:
        process.terminate()
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


@contextmanager
def opencode_server(label):
    port = free_port()
    password = 'isolated-fixture-password'
    authorization = b64encode(f'opencode:{password}'.encode()).decode()

    def api(path, payload=None):
        request = Request(
            f'http://127.0.0.1:{port}/api/{path}',
            data=None if payload is None else json.dumps(payload).encode(),
            headers={'Content-Type': 'application/json', 'Authorization': f'Basic {authorization}'},
        )
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    command = [OPENCODE, 'serve', '--hostname', '127.0.0.1', '--port', str(port)]
    with child(command, WORK / f'opencode-{label}.log', {**os.environ, 'OPENCODE_PASSWORD': password}) as process:
        def available():
            assert process.poll() is None, f'OpenCode exited with code {process.returncode}'
            try:
                return api('session')
            except URLError:
                return None

        try:
            wait_for(available, 'OpenCode HTTP API')
            yield api
        except Exception:
            if EVENTS.exists():
                print(EVENTS.read_text()[-8000:], flush=True)
            raise


@contextmanager
def memrova_daemon(label):
    command = [
        '/node', sys.argv[1], 'daemon', '--local', '--project', 'fixture', '--profile', 'fixture',
        '--source', 'opencode', '--harness-version', '2.6.7', '--root', PROJECT,
        '--path', OPENCODE_DB, '--home', MEMROVA_HOME, '--json',
    ]
    with child(command, WORK / f'memrova-{label}.log') as process:
        def available():
            assert process.poll() is None, f'Memrova exited with code {process.returncode}'
            return (MEMROVA_HOME / 'agent.sock').exists()

        wait_for(available, 'Memrova local daemon')
        yield


def read_sql(path, query, parameters=()):
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=1)) as db:
        return db.execute(query, parameters).fetchall()


def memrova_rows():
    return read_sql(MEMROVA_HOME / 'local.db', '''
        SELECT id, conversation_id, seq, redacted_text FROM messages
        WHERE stream = 'project:fixture' ORDER BY rowid
    ''')


def wait_for_memrova(texts):
    def matching():
        rows = memrova_rows()
        actual = [row[3] for row in rows]
        assert all(text in texts for text in actual) and len(actual) == len(set(actual)), actual
        if sorted(actual) == sorted(texts):
            return rows

    return wait_for(matching, 'visible Memrova rows')


def assert_memrova_privacy():
    database = MEMROVA_HOME / 'local.db'
    forbidden = [SECRET, THOUGHT, FOREIGN_QUESTION, FOREIGN_ANSWER, EXCLUDED_QUESTION, EXCLUDED_ANSWER]
    for text in forbidden:
        assert read_sql(database, 'SELECT count(*) FROM messages WHERE instr(payload, ?) > 0', (text,)) == [(0,)]
        assert read_sql(database, 'SELECT count(*) FROM messages_fts WHERE messages_fts MATCH ?', (f'"{text}"',)) == [(0,)]
    assert read_sql(database, 'SELECT count(*) FROM messages_fts WHERE messages_fts MATCH ?', (f'"{ANSWER}"',)) == [(1,)]
    assert read_sql(database, 'SELECT count(*) FROM outbox') == [(0,)]


def event_rows():
    if not EVENTS.exists():
        return []
    text = EVENTS.read_text()
    return [json.loads(line) for line in text.split('\n')[:-1]]


def session_events(session_id):
    return [
        row['event'] for row in event_rows()
        if row.get('event', {}).get('data', {}).get('sessionID') == session_id
    ]


def find_event(session_id, event_type):
    return next((event for event in session_events(session_id) if event['type'] == event_type), None)


def listeners_for(event):
    return {row['listener'] for row in event_rows() if row.get('event') == event}


def messages(api, session):
    return api(f"session/{session['id']}/message?order=asc")['data']


def matching_messages(api, session, role):
    return [message for message in messages(api, session) if message['type'] == role]


def create_session(api, directory):
    return api('session', {
        'title': f'Synthetic {directory.name}', 'location': {'directory': str(directory)},
        'model': {'providerID': 'fixture', 'id': 'fixture'},
    })['data']


def send_prompt(api, session, text):
    return api(f"session/{session['id']}/prompt", {'text': text})['data']['id']


def assert_turn(api, session, prompt_id, question, answer):
    session_id = session['id']
    wait_for(lambda: find_event(session_id, 'session.execution.succeeded'), 'plugin completion event')
    delivered = find_event(session_id, 'session.inbox.delivered')
    ended = find_event(session_id, 'session.step.ended')
    assert delivered['data']['inboxID'] == prompt_id
    assert delivered['durable']['aggregateID'] == ended['durable']['aggregateID'] == session_id
    assert delivered['durable']['seq'] < ended['durable']['seq']
    assistant_id = ended['data']['assistantMessageID']
    assert assistant_id.startswith('msg_') and assistant_id != prompt_id

    visible = [message for message in messages(api, session) if message['type'] in ('user', 'assistant')]
    assert [message['id'] for message in visible] == [prompt_id, assistant_id]
    user, assistant = visible
    assert user['text'] == question
    assert assistant['time']['completed'] >= assistant['time']['created']
    assert [part['text'] for part in assistant['content'] if part['type'] == 'text'] == [answer]
    text_ended = find_event(session_id, 'session.text.ended')
    assert text_ended['data']['assistantMessageID'] == assistant_id
    assert text_ended['data']['text'] == answer
    assert text_ended['durable']['seq'] < ended['durable']['seq']
    if question == QUESTION:
        assert [part['text'] for part in assistant['content'] if part['type'] == 'reasoning'] == [THOUGHT]
    for event in (delivered, ended):
        assert event['id'].startswith('evt_')
        assert event['created'] > 0
        assert event['location'] == session['location']
    persisted = api(f'session/{session_id}')['data']
    plugin_info = wait_for(lambda: next((row['session'] for row in event_rows()
        if row.get('session', {}).get('id') == session_id), None), 'plugin session lookup')
    assert persisted['projectID'] == session['projectID'] == plugin_info['projectID']
    assert persisted['location'] == session['location'] == plugin_info['location']
    for message in (user, assistant):
        detail = api(f"session/{session_id}/message/{message['id']}")['data']
        assert detail == message
    assert read_sql(OPENCODE_DB, 'SELECT project_id, directory FROM session_v2 WHERE id = ?', (session_id,)) == [
        (session['projectID'], session['location']['directory']),
    ]
    started = find_event(session_id, 'session.step.started')
    assert read_sql(OPENCODE_DB, '''
        SELECT id, type, seq, json_extract(data, '$.time.completed')
        FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq
    ''', (session_id,)) == [
        (prompt_id, 'user', delivered['durable']['seq'], None),
        (assistant_id, 'assistant', started['durable']['seq'], assistant['time']['completed']),
    ]
    assert read_sql(OPENCODE_DB, '''
        SELECT json_extract(data, '$.text') FROM session_part
        WHERE session_id = ? AND message_id = ? AND type = 'text' ORDER BY ordinal
    ''', (session_id, assistant_id)) == [(answer,)]
    return visible


def run():
    assert subprocess.check_output([OPENCODE, '--version'], text=True).strip() == 'opencode v2.6.7'
    collect = Path('/node').is_file()
    git_fixture(PROJECT)
    git_fixture(FOREIGN)
    EXCLUDED.mkdir()
    (PROJECT / '.memoryignore').write_text('excluded/\n')
    with ThreadingHTTPServer(('127.0.0.1', 0), Model) as model:
        threading.Thread(target=model.serve_forever, daemon=True).start()
        prepare_config(model.server_address[1])
        enabled = memrova_daemon('first') if collect else nullcontext()
        with enabled:
            assert not OPENCODE_DB.exists()
            with opencode_server('first') as api:
                session = create_session(api, PROJECT)
                prompt_id = send_prompt(api, session, QUESTION)
                assert Model.saw_partial.wait(15), 'The synthetic model was not called'
                wait_for(lambda: find_event(session['id'], 'session.text.delta'), 'plugin text delta')
                incomplete, = matching_messages(api, session, 'assistant')
                assert 'completed' not in incomplete['time']
                assert find_event(session['id'], 'session.step.ended') is None
                if collect:
                    wait_for_memrova([REDACTED_QUESTION])
                Model.release.set()
                visible = assert_turn(api, session, prompt_id, QUESTION, ANSWER)
                if collect:
                    accepted = wait_for_memrova([REDACTED_QUESTION, ANSWER])
                    assert accepted[0][1] == accepted[1][1] and accepted[0][2] < accepted[1][2]

                foreign = create_session(api, FOREIGN)
                foreign_prompt_id = send_prompt(api, foreign, FOREIGN_QUESTION)
                assert_turn(api, foreign, foreign_prompt_id, FOREIGN_QUESTION, FOREIGN_ANSWER)
                created = find_event(foreign['id'], 'session.created')['data']
                assert created['projectID'] == foreign['projectID']
                assert created['location'] == foreign['location']
                assert session['projectID'] != foreign['projectID']
                assert session['location']['directory'] == str(PROJECT)
                assert foreign['location']['directory'] == str(FOREIGN)
                foreign_step = find_event(foreign['id'], 'session.step.ended')
                wait_for(lambda: listeners_for(foreign_step) == {str(PROJECT), str(FOREIGN)},
                         'both plugins to receive the foreign event')

                excluded = create_session(api, EXCLUDED)
                excluded_prompt_id = send_prompt(api, excluded, EXCLUDED_QUESTION)
                assert_turn(api, excluded, excluded_prompt_id, EXCLUDED_QUESTION, EXCLUDED_ANSWER)
                assert excluded['projectID'] == session['projectID']
                assert excluded['location']['directory'] == str(EXCLUDED)
                if collect:
                    assert_memrova_privacy()

        with opencode_server('restart') as api:
            assert [message for message in messages(api, session) if message['type'] in ('user', 'assistant')] == visible
            offline = create_session(api, PROJECT)
            offline_prompt_id = send_prompt(api, offline, OFFLINE_QUESTION)
            assert_turn(api, offline, offline_prompt_id, OFFLINE_QUESTION, OFFLINE_ANSWER)
        assert not any('error' in row for row in event_rows())
        model.shutdown()
    print('OpenCode 2.6.7 delivered native plugin events and persisted synthetic turns by project and directory.')
    if collect:
        assert memrova_rows() == accepted
        with memrova_daemon('restart'):
            texts = [REDACTED_QUESTION, ANSWER, OFFLINE_QUESTION, OFFLINE_ANSWER]
            resumed = wait_for_memrova(texts)
            assert resumed[:2] == accepted
            assert_memrova_privacy()
        assert memrova_rows() == resumed
        print('Memrova collected one live turn, excluded private and foreign material, and caught up once after restart.')


if __name__ == '__main__':
    run()
