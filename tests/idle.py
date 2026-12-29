"""Linux procfs sampling for the disposable two-device idle fixture."""

from collections import defaultdict
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, ProxyHandler, Request


def indexed(path, device):
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=1)) as db:
        vector = db.execute('SELECT model, dimension, length(vector) FROM memory_vectors').fetchone()
        messages, shortest, longest, mean = db.execute('''
            SELECT count(*), min(n), max(n), avg(n)
            FROM (SELECT length(CAST(redacted_text AS BLOB)) AS n FROM messages)
        ''').fetchone()
        pending = db.execute('SELECT count(*) FROM outbox WHERE state=\'pending\'').fetchone()[0] if device else 0
    return {
        'messages': messages, 'message_bytes_min': shortest, 'message_bytes_max': longest,
        'message_bytes_mean': mean, 'vector': vector, 'outbox_pending': pending,
        'database_bytes': path.stat().st_size,
    }


def await_indexing(paths, url, password):
    endpoint = urlsplit(url)
    # The normal device fixture configures SSL_CERT_FILE for its loopback
    # certificate. Only the optional latency fixture uses plain HTTP.
    assert endpoint.scheme in ('http', 'https') and endpoint.hostname == '127.0.0.1' and endpoint.port
    opener = build_opener(ProxyHandler({}))

    def api(route, body=None, token=None):
        headers = {'x-memrova-protocol': '1'}
        if token:
            headers['authorization'] = 'Bearer ' + token
        if body is not None:
            headers['content-type'] = 'application/json'
        request = Request(url + '/v1/' + route, headers=headers,
                          data=None if body is None else json.dumps(body).encode())
        with opener.open(request, timeout=5) as response:
            return json.load(response)

    def await_value(read, ok):
        end = time.monotonic() + 30
        while time.monotonic() < end:
            result = read()
            if ok(result):
                return result
            time.sleep(0.2)
        raise RuntimeError('Timed out while waiting for the idle fixture to finish indexing')

    await_value(lambda: [indexed(paths[name], True) for name in ('device_a', 'device_b')],
                lambda rows: all(row['vector'] and row['outbox_pending'] == 0 for row in rows))
    token = api('login', {'password': password})['token']
    api('jobs', {'id': 'idle-index', 'stream': 'project:demo', 'branch': 'main'}, token)
    await_value(lambda: api('jobs/idle-index', token=token), lambda job: job['state'] in ('done', 'failed'))
    details = {name: indexed(path, name != 'server') for name, path in paths.items()}
    assert all(row['vector'] and row['outbox_pending'] == 0 for row in details.values())
    return details


def bus_pid(name):
    command = ['dbus-send', '--session', '--print-reply', '--dest=org.freedesktop.DBus',
               '/org/freedesktop/DBus', 'org.freedesktop.DBus.GetConnectionUnixProcessID', 'string:' + name]
    result = subprocess.check_output(command, text=True, timeout=5)
    return int(result.split('uint32 ')[1].split()[0])


def snapshot(roots):
    processes = {}
    children = defaultdict(list)
    for path in Path('/proc').iterdir():
        if not path.name.isdecimal():
            continue
        try:
            fields = (path / 'stat').read_bytes().rsplit(b')', 1)[1].split()
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
        if fields[0] in (b'Z', b'X'):
            continue
        pid = int(path.name)
        own = int(fields[11]) + int(fields[12])
        reaped = int(fields[13]) + int(fields[14])
        processes[pid] = (own, reaped, int(fields[19]), int(fields[21]))
        children[int(fields[1])].append(pid)
    readings = {}
    for name, pid in roots.items():
        if pid not in processes:
            raise RuntimeError('Process exited during idle measurement: ' + name)
        own, reaped, start, rss = processes[pid]
        descendants = children[pid].copy()
        child_cpu, child_rss = reaped, 0
        for child in descendants:
            child_own, child_reaped, _, pages = processes[child]
            child_cpu += child_own + child_reaped
            child_rss += pages
            descendants.extend(children[child])
        readings[name] = (start, own, child_cpu, rss, child_rss, len(descendants))
    return readings


def idle_sample(roots, seconds=600):
    roots = {**roots, 'shared_bus': bus_pid('org.freedesktop.DBus'),
             'shared_secret_service': bus_pid('org.freedesktop.secrets')}
    started = time.monotonic()
    initial = snapshot(roots)
    samples = {name: [value] for name, value in initial.items()}
    print(json.dumps({'idle_started_seconds': seconds, 'roots': list(roots)}), flush=True)
    target = started
    while target < started + seconds:
        target = min(max(target + 1, time.monotonic()), started + seconds)
        time.sleep(max(0, target - time.monotonic()))
        for name, value in snapshot(roots).items():
            assert value[0] == initial[name][0], 'Process ID reused during idle measurement'
            samples[name].append(value)
    elapsed = time.monotonic() - started
    hz = os.sysconf('SC_CLK_TCK')
    kib_per_page = os.sysconf('SC_PAGE_SIZE') / 1024
    result = {}
    for name, series in samples.items():
        first, last = series[0], series[-1]
        own_cpu = (last[1] - first[1]) / hz
        child_cpu = (last[2] - first[2]) / hz
        assert own_cpu >= 0 and child_cpu >= 0, 'CPU counters regressed during idle measurement'
        total_pages = [row[3] + row[4] for row in series]
        result[name] = {
            'cpu_mean_pct_one_core': round((own_cpu + child_cpu) * 100 / elapsed, 5),
            'cpu_seconds_root': own_cpu, 'cpu_seconds_children': child_cpu,
            'rss_mean_kib': round(sum(total_pages) * kib_per_page / len(series), 1),
            'rss_min_kib': round(min(total_pages) * kib_per_page),
            'rss_peak_kib': round(max(total_pages) * kib_per_page),
            'rss_peak_children_kib': round(max(row[4] for row in series) * kib_per_page),
            'max_sampled_children': max(row[5] for row in series),
        }
    return {'idle_seconds': round(elapsed, 3), 'samples': len(series), 'clock_ticks_per_s': hz,
            'page_kib': kib_per_page, 'processes': result}
