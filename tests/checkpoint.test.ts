import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { collect, cache } from '../apps/daemon/cache.js'
import { action, currentBranch } from '../apps/daemon/actions.js'

let temp: string, home: string, repo: string

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'memrova-checkout-'))
  home = join(temp, 'memrova')
  repo = join(temp, process.platform === 'win32' ? 'repo' : 'repo ')
  const gitHome = join(temp, 'git-home')
  mkdirSync(repo)
  mkdirSync(gitHome)
  mkdirSync(home)
  vi.stubEnv('HOME', gitHome)
  vi.stubEnv('XDG_CONFIG_HOME', gitHome)
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(gitHome, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CEILING_DIRECTORIES', temp)
  for (const key of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_CONFIG',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_PARAMETERS',
  ])
    vi.stubEnv(key, undefined)
  git('init', '-q', '--template=', '-b', 'main')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(temp, { recursive: true, force: true })
})

function git(...args: string[]) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
}

async function saveCheckpoint(root: string) {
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
  const db = cache(home, true)
  try {
    const message_id = db.prepare('SELECT id FROM messages').get()!.id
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
    return { db, ws }
  } catch (error) {
    db.close()
    throw error
  }
}

it('discovers missing untracked work on checkpoint while excluding private paths', async () => {
  writeFileSync(join(repo, '.memoryignore'), 'private.ts\n')
  for (const name of ['file.ts', 'private.ts', '.env']) writeFileSync(join(repo, name), 'synthetic')
  const { db, ws } = await saveCheckpoint(repo)
  try {
    const state = JSON.stringify(action(db, ws, 'handoff_get', {}))
    expect(state).toContain('file.ts')
    expect(state).not.toContain('private.ts')
    expect(state).not.toContain('.env')
    expect(JSON.stringify(action(db, ws, 'context_get', {}))).not.toContain('dirty_files_require_review')
    renameSync(join(repo, 'file.ts'), join(home, 'file.ts'))
    expect(JSON.stringify(action(db, ws, 'context_get', {}))).toContain('dirty_files_require_review')
  } finally {
    db.close()
  }
})

it('keeps dirty checkpoint paths and hashes inside the selected monorepo package', async () => {
  const root = join(repo, 'packages', 'app [fixture]')
  const sibling = root + '-sibling'
  mkdirSync(join(root, 'nested'), { recursive: true })
  mkdirSync(sibling)
  writeFileSync(join(root, '.memoryignore'), 'private.ts\n')
  writeFileSync(join(root, '.gitignore'), 'git-ignored.ts\n')
  writeFileSync(join(root, 'git-ignored.ts'), 'ignored')
  for (const path of ['old.ts', 'leaving.ts', 'private.ts', '.env']) writeFileSync(join(root, path), 'inside')
  for (const path of ['incoming.ts', 'sibling.ts']) writeFileSync(join(sibling, path), 'outside')
  writeFileSync(join(repo, 'top.ts'), 'top')
  git('add', '--all')
  renameSync(join(root, 'old.ts'), join(root, 'nested', 'new name.ts'))
  renameSync(join(root, 'leaving.ts'), join(sibling, 'stayed-outside.ts'))
  renameSync(join(sibling, 'incoming.ts'), join(root, 'arrived.ts'))

  const { db, ws } = await saveCheckpoint(root)
  try {
    const handoff = action(db, ws, 'handoff_get', {}).result
    expect(handoff).toMatchObject([
      {
        payload: {
          dirty_paths: ['leaving.ts', 'old.ts', 'arrived.ts', 'nested/new name.ts'],
          dirty_hashes: {
            'arrived.ts': createHash('sha256').update('outside').digest('hex'),
            'nested/new name.ts': createHash('sha256').update('inside').digest('hex'),
          },
        },
      },
    ])
    for (const path of [
      'private.ts',
      '.env',
      'git-ignored.ts',
      '-sibling',
      'sibling.ts',
      'stayed-outside.ts',
      'incoming.ts',
      'top.ts',
    ])
      expect(JSON.stringify(handoff)).not.toContain(path)
    expect(JSON.stringify(action(db, ws, 'context_get', {}))).toContain('dirty_files_require_review')

    git('symbolic-ref', 'HEAD', 'refs/heads/feature')
    const stale = { ...ws, branch: 'main' }
    expect(action(db, stale, 'handoff_get', {})).toMatchObject({ branch: 'feature', result: [] })
    expect(action(db, stale, 'search_chats', { query: 'Export' }).result).toEqual([])
  } finally {
    db.close()
  }
})

it('rejects a branch override when Git finds a direct HEAD in the worktree', () => {
  const root = join(repo, 'package')
  mkdirSync(root)
  expect(currentBranch(root, 'fallback')).toBe('main')
  writeFileSync(join(repo, 'object'), 'synthetic blob')
  const hash = git('hash-object', '-w', 'object')
  // A direct object ref reaches the detached path without creating a commit.
  writeFileSync(join(repo, '.git', 'HEAD'), `${hash}\n`)
  expect(currentBranch(root, 'fallback')).toBeUndefined()
  expect(currentBranch(temp, 'fallback')).toBe('fallback')
})
