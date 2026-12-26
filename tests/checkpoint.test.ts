import { it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { collect, cache } from '../apps/daemon/cache.js'
import { action } from '../apps/daemon/actions.js'

it('discovers missing untracked work on checkpoint while excluding private paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memrova-git-'))
  const home = mkdtempSync(join(tmpdir(), 'memrova-home-'))
  const db = cache(home, true)
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', root])
    const path = join(home, 'records.jsonl')
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        conversation_id: 't',
        message_id: 'm',
        role: 'user',
        timestamp: new Date().toISOString(),
        text: 'Export',
        branch: 'main',
      }) + '\n',
    )
    await collect(home, {
      local: true,
      path,
      root,
      profile: 'fixture',
      source: 'generic',
      project: 'demo',
      consent: true,
    })
    const message_id = db.prepare('SELECT id FROM messages').get()!.id
    writeFileSync(join(root, '.memoryignore'), 'private.ts\n')
    for (const name of ['file.ts', 'private.ts', '.env']) writeFileSync(join(root, name), 'synthetic')
    const ws = { root, stream: 'project:demo', local: true }
    action(db, ws, 'handoff_save', {
      entity_id: 'task',
      op_id: 'one',
      base_rev: null,
      payload: {
        task_id: 't',
        goal: 'Export',
        branch: 'main',
        done: [],
        checks: [],
        pending: [],
        failed_attempts: [],
        dirty_paths: [],
        next: 'Test empty',
        sources: [message_id],
      },
    })
    const state = JSON.stringify(action(db, ws, 'handoff_get', {}))
    expect(state).toContain('file.ts')
    expect(state).not.toContain('private.ts')
    expect(state).not.toContain('.env')
    expect(JSON.stringify(action(db, ws, 'context_get', {}))).not.toContain('dirty_files_require_review')
    renameSync(join(root, 'file.ts'), join(home, 'file.ts'))
    expect(JSON.stringify(action(db, ws, 'context_get', {}))).toContain('dirty_files_require_review')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
