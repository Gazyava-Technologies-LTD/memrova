import { createBackup, restoreBackup } from '../packages/backup/index.js'
import { loadJournal } from '../packages/backup/server.js'
import { connect as open, file } from '../packages/database/index.js'
import { expect, it } from 'vitest'
import { mkdirSync, existsSync, renameSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, randomBytes } from 'node:crypto'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'
import { collect, cache, writer } from '../apps/daemon/cache.js'
import { Client } from '../packages/sdk/index.js'
import { sync, queueStatus } from '../packages/sync/index.js'
import { prepareContext } from '../packages/memory/index.js'
import { searchMessages } from '../packages/database/messages.js'

it('transfers source-backed work and purges derivatives on two offline caches via authenticated HTTP', async () => {
  // The live HTTP fixture exercises the production free-space reserve.
  const root = mkdtempSync(join(process.env.MEMROVA_TRANSFER_TMP || tmpdir(), 'memrova-transfer-'))
  const home = join(root, 'server'),
    a = join(root, 'a'),
    b = join(root, 'b')
  const password = randomUUID()
  await setup(home, password)
  const mirror = join(root, 'external')
  mkdirSync(mirror)
  const journal = { path: join(mirror, 'deletions.mrv'), key: randomBytes(32) }
  const archive = join(root, 'snapshot.mrv')
  const recovered = join(root, 'restored')
  let { app, url } = await start({ home, journal }, '127.0.0.1', 0)
  const path = join(root, 'session.jsonl')
  const stream = 'project:export'
  const dbA = cache(a),
    dbB = cache(b)
  try {
    let anon = new Client(url),
      admin = await anon.login(password)
    const grants = new Map<string, string>()
    const connect = async (name: string) => {
      if (!grants.has(name))
        grants.set(name, (await anon.claim(name, (await admin.request('/v1/pairings', {})).code)).token)
      return new Client(url, grants.get(name))
    }
    let first = await connect('A'),
      second = await connect('B')
    await admin.request('/v1/projects', { id: 'export' })
    const spec = await first.request('/v1/openapi.json')
    expect(
      spec.paths['/v1/sync/push'].post.responses['200'].content['application/json'].schema.properties.results
        .type,
    ).toBe('array')
    const binding = {
      profile: 'work',
      project_id: 'export',
      root_hash: '0'.repeat(64),
      remote: 'https://github.com/synthetic/export.git',
    }
    expect(await first.request('/v1/bindings', binding)).toEqual({ project_id: 'export' })
    expect(
      await second.request('/v1/bindings', { ...binding, remote: 'git@github.com:synthetic/export.git' }),
    ).toEqual({ project_id: 'export' })
    await expect(
      second.request('/v1/bindings', { ...binding, remote: 'https://example.org/fork' }),
    ).rejects.toMatchObject({ statusCode: 409 })
    await expect(second.pull({ stream: 'project:missing' })).rejects.toMatchObject({ statusCode: 404 })
    writeFileSync(
      path,
      JSON.stringify({
        type: 'user',
        sessionId: 'session',
        uuid: 'one',
        cwd: root,
        gitBranch: 'feat',
        timestamp: new Date().toISOString(),
        message: { content: 'Экспорт JSONL\npassword=SYNTHETICSECRET' },
      }) + '\n',
    )
    const args = { source: 'claude-code', profile: 'work', project: 'export', path, root, consent: true }
    await collect(a, args)
    expect(queueStatus(dbA, stream).pending).toBe(1)
    const row = searchMessages(dbA, 'JSONL', 20, stream)[0]
    const id = String(row.id)
    expect(JSON.stringify(row)).not.toContain('SYNTHETICSECRET')
    const write = writer(dbA, stream)
    write({
      type: 'handoff.save',
      op_id: 'task1',
      entity_id: 't1',
      base_rev: null,
      payload: {
        task_id: 't1',
        branch: 'feat',
        head: 'abcdef1',
        goal: 'Export',
        done: ['JSONL'],
        checks: [{ name: 'unit', result: 'passed', evidence: id }],
        pending: ['Empty project'],
        failed_attempts: ['buffer'],
        dirty_paths: ['export.ts'],
        next: 'Test empty project',
        sources: [id],
      },
    })
    expect((await sync(dbA, stream, first)).applied).toBe(2)
    await sync(dbB, stream, second)
    const scope = { branch: 'feat', head: 'abcdef2', files: {} }
    const context = prepareContext(dbB, stream, scope)
    expect(context.state).toBe('resume')
    for (const expected of [
      'missing',
      'export.ts',
      'buffer',
      'JSONL',
      id,
      'reported_checks',
      'Test empty project',
    ])
      expect(context.text).toContain(expected)
    expect((await second.getContext(stream, { branch: 'main' })).state).toBe('no-task')
    const remote = await second.getContext(stream, scope)
    expect(remote.delivery).toBe('prepared')
    expect((await second.request('/v1/context/' + remote.context_id + '?stream=' + stream)).delivery).toBe(
      'sent',
    )
    expect(await Array.fromAsync(second.messages(stream, String(row.conversation_id), 1))).toHaveLength(1)
    expect((await second.search(stream, { branch: 'feat', query: 'JSONL' })).messages).toHaveLength(1)
    const op = {
      type: 'memory.create' as const,
      entity_id: 'm',
      op_id: 'm1',
      base_rev: null,
      payload: {
        kind: 'decision' as const,
        body: 'JSONL',
        status: 'unverified' as const,
        evidence: [{ message_id: id }],
      },
    }
    expect((await first.remember(stream, op)).outcome).toBe('applied')
    const oldPreview = await admin.request('/v1/deletions/preview', { stream, entity_id: id })
    expect(
      (
        await first.update(stream, {
          ...op,
          op_id: 'm2',
          type: 'memory.update',
          base_rev: 1,
          payload: { ...op.payload, body: 'JSONL format' },
        })
      ).revision,
    ).toBe(2)
    expect((await second.search(stream, { branch: 'feat', query: 'JSONL' })).memories.hits).toHaveLength(1)
    await expect(
      admin.request('/v1/deletions/confirm', {
        stream,
        entity_id: id,
        password,
        confirmation: oldPreview.confirmation,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'preview_changed' })
    const job = { id: 'index1', stream, branch: 'feat' }
    await expect(second.request('/v1/jobs', job)).rejects.toMatchObject({ statusCode: 403 })
    await admin.request('/v1/jobs', job)
    await expect.poll(async () => (await admin.request('/v1/jobs/index1')).state).toBe('done')
    expect((await admin.request('/v1/jobs', job)).indexed).toBe(1)
    await sync(dbB, stream, second)
    await app.close()
    createBackup(home, archive, journal.key)
    ;({ app, url } = await start({ home, journal }, '127.0.0.1', 0))
    anon = new Client(url)
    admin = await anon.login(password)
    first = await connect('A')
    second = await connect('B')
    expect(existsSync(journal.path)).toBe(true)
    const target = { stream, entity_id: id }
    const preview = await second.request('/v1/deletions/preview', target)
    expect(preview.ids).toHaveLength(3)
    const deletion = { ...target, password, confirmation: preview.confirmation }
    await expect(first.request('/v1/deletions/confirm', deletion)).rejects.toMatchObject({ statusCode: 403 })
    renameSync(mirror, mirror + '.away')
    await expect(admin.request('/v1/deletions/confirm', deletion)).rejects.toMatchObject({
      statusCode: 503,
      code: 'deletion_journal_pending',
    })
    expect((await admin.search(stream, { branch: 'feat', query: 'JSONL' })).messages).toEqual([])
    renameSync(mirror + '.away', mirror)
    const retry = await admin.request('/v1/deletions/preview', target)
    expect(
      await admin.request('/v1/deletions/confirm', { ...deletion, confirmation: retry.confirmation }),
    ).toMatchObject({ deleted: 0 })
    expect(loadJournal(journal.path, journal.key).streams[1].ids.sort()).toEqual([id, 'm', 't1'].sort())
    await collect(b, args)
    for (const [db, client] of [
      [dbB, second],
      [dbA, first],
    ] as const) {
      expect((await sync(db, stream, client)).pending).toBe(0)
      expect(prepareContext(db, stream, scope).text).not.toContain('JSONL')
      expect(searchMessages(db, 'JSONL', 20, stream)).toHaveLength(0)
    }
    await collect(a, args)
    expect((await sync(dbA, stream, first)).applied).toBe(0)
    expect(() => restoreBackup(archive, recovered, journal.key, join(root, 'absent'))).toThrow()
    expect(existsSync(recovered)).toBe(false)
    restoreBackup(archive, recovered, journal.key, journal.path)
    const restored = open(file(recovered, 'export')).db
    try {
      expect(searchMessages(restored, 'JSONL', 20, stream)).toEqual([])
      expect(prepareContext(restored, stream, scope).text).not.toContain('JSONL')
      for (const table of ['sync_sources', 'sync_revisions', 'memory_index', 'memory_vectors']) {
        expect(restored.prepare('SELECT 1 FROM ' + table).all()).toEqual([])
      }
    } finally {
      restored.close()
    }
  } finally {
    await app.close()
    dbA.close()
    dbB.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 20000)
