"""Opt-in CLI round trip. Run only with an isolated Moto S3 emulator."""

from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sqlite3
from contextlib import closing
from tempfile import TemporaryDirectory

import boto3
from moto.server import ThreadedMotoServer


def exercise(directory, endpoint):
    cli = Path('dist/apps/cli/index.js').resolve()
    home = directory / 'server'
    archive = directory / 'snapshot.mrv'
    journal = directory / 'journal.mrv'
    recovered = directory / 'recovered.mrv'
    target = directory / 'restored'
    key = directory / 'recovery.key'
    config = directory / 'config.json'
    region = 'us-east-1'
    bucket = 'test-archives'
    settings = dict(endpoint=endpoint, region=region, bucket=bucket, accessKeyId='test-only',
                    secretAccessKey='synthetic-moto-test')
    config.write_text(json.dumps(settings))
    config.chmod(0o600)
    client = boto3.client('s3', region_name=region, endpoint_url=endpoint,
                          aws_access_key_id=settings['accessKeyId'],
                          aws_secret_access_key=settings['secretAccessKey'])
    client.create_bucket(Bucket=bucket)

    def run(*args, expected=0):
        proc = subprocess.run(['node', cli, '--json', '--home', home, *args], text=True,
                              capture_output=True, timeout=30, cwd=directory,
                              env=dict(PATH=os.environ['PATH'], HOME=str(directory)))
        assert settings['secretAccessKey'] not in proc.stdout + proc.stderr
        assert proc.returncode == expected, (proc.returncode, proc.stderr)
        if expected == 0:
            return json.loads(proc.stdout)

    run('migrate', 'first', 'second')
    if os.environ.get('MEMROVA_S3_LARGE') == '1':
        with closing(sqlite3.connect(home / 'projects' / 'first.db')) as db:
            db.execute("""WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<36000)
              INSERT INTO messages(stream,id,conversation_id,seq,redacted_text)
              SELECT 'project:first', CAST(i AS TEXT), 'one', i, 'restore ' || printf('%3800d', i) FROM seq""")
            db.commit()
    secret = ['--key-file', key]
    run('backup', 'keygen', *secret)
    run('backup', 'create', '--path', archive, *secret)
    run('backup', 'journal', '--path', journal, *secret)
    transfer = [*secret, '--s3-config', config]
    put = ['backup', 'upload', '--path', archive, *transfer]
    run(*put, '--local', expected=2)
    run(*put, '--offline', expected=2)
    assert client.list_objects_v2(Bucket=bucket)['KeyCount'] == 0
    if os.environ.get('MEMROVA_S3_LARGE') == '1':
        assert archive.stat().st_size > 128 * 1024 * 1024
    receipt = run(*put)
    digest = sha256(archive.read_bytes()).hexdigest()
    assert receipt == dict(created=True, verified=True, sha256=digest, bytes=archive.stat().st_size)
    assert run(*put) == {**receipt, 'created': False}
    objects = client.list_objects_v2(Bucket=bucket)['Contents']
    assert [entry['Key'] for entry in objects] == ['memrova/v1/' + digest + '.mrv']
    get = ['backup', 'download', *transfer, '--sha256', digest, '--path', recovered]
    assert run(*get)['verified']
    assert recovered.read_bytes() == archive.read_bytes()
    run(*get, expected=2)
    assert run('restore', *secret, '--journal', journal, '--path', recovered, '--target', target)['databases'] == 3
    client.put_object(Bucket=bucket, Key=objects[0]['Key'], Body=b'invalid fixture')
    run(*put, expected=1)
    run('backup', 'download', *transfer, '--sha256', digest, '--path', directory / 'bad.mrv', expected=1)
    assert not (directory / 'bad.mrv').exists()
    print('Encrypted bytes:', archive.stat().st_size)
    print('S3 emulator verified encrypted upload, repeat, recovery of three databases and damaged-object refusal.')


if __name__ == '__main__':
    os.umask(0o077)
    server = ThreadedMotoServer(ip_address='127.0.0.1', port=0, verbose=False)
    server.start()
    try:
        with TemporaryDirectory() as tmp:
            exercise(Path(tmp), 'http://127.0.0.1:' + str(server.get_host_and_port()[1]))
    finally:
        server.stop()
