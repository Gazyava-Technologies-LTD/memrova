import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireWriter } from '../dist/packages/backup/lock.js'
import { connect, file, migrate } from '../dist/packages/database/index.js'
import { applyDevice, applyOwner } from '../dist/packages/sync/index.js'

const cli = fileURLToPath(new URL('../dist/apps/cli/index.js', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'memrova-consolidation-'))
const stream = 'project:demo'
const projectArgs = ['--home', home, '--project', 'demo', '--json']
const command = (mode, ...options) =>
  spawnSync(process.execPath, [cli, 'memory', 'consolidate', mode, ...projectArgs, ...options], {
    encoding: 'utf8',
  })

function read(result) {
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

function seed() {
  const { db } = connect(file(home, 'demo'), false)
  try {
    for (const [letter, entity_id] of [
      ['a', 'canonical'],
      ['b', 'duplicate'],
    ]) {
      const id = letter.repeat(64)
      const body = 'Use JSONL for export'
      const message = {
        id,
        conversation_id: id,
        native_id: id,
        native_key: id,
        source: 'generic',
        profile: 'fixture',
        role: 'user',
        kind: 'text',
        seq: 1,
        redacted_text: body,
        occurred_at: '2026-01-01T00:00:00Z',
        origin_type: 'log',
      }
      assert.equal(
        applyOwner(db, stream, {
          op_id: randomUUID(),
          entity_id: id,
          base_rev: null,
          type: 'message.put',
          payload: message,
        }).outcome,
        'applied',
      )
      const payload = {
        kind: 'decision',
        status: 'unverified',
        body,
        evidence: [{ message_id: id, conversation_id: id }],
      }
      assert.equal(
        applyDevice(
          db,
          stream,
          {
            op_id: randomUUID(),
            entity_id,
            base_rev: null,
            type: 'memory.create',
            payload: letter === 'a' ? payload : { ...payload, body: 'Use plain JSON' },
          },
          letter,
        ).outcome,
        'applied',
      )
      if (letter === 'b') {
        assert.equal(
          applyDevice(
            db,
            stream,
            {
              op_id: randomUUID(),
              entity_id,
              base_rev: 1,
              type: 'memory.update',
              payload,
            },
            letter,
          ).outcome,
          'applied',
        )
      }
    }
  } finally {
    db.close()
  }
}

try {
  migrate(home, ['demo'])
  seed()
  const release = acquireWriter(home)
  try {
    const locked = command('preview')
    assert.equal(locked.status, 1)
    assert.equal(locked.stdout, '')
  } finally {
    release()
  }
  const preview = read(command('preview'))
  assert.equal(preview.matches, 1)
  assert.deepEqual(preview.changes, [
    {
      canonical_id: 'canonical',
      duplicate_ids: ['duplicate'],
      evidence_count: 2,
      updates_evidence: true,
    },
  ])
  assert.equal(command('apply').status, 2)
  const stale = command('apply', '--confirmation', '0'.repeat(64))
  assert.equal(stale.status, 5)
  assert.match(stale.stderr, /Consolidation preview changed/)
  assert.deepEqual(read(command('preview')), preview)
  assert.equal(read(command('apply', '--confirmation', preview.confirmation)).archived, 1)
  assert.equal(read(command('preview')).matches, 0)
  assert.equal(command('apply', '--confirmation', preview.confirmation).status, 5)
} finally {
  rmSync(home, { recursive: true, force: true })
}
