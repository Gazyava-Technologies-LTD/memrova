import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { exportMarkdown } from '../packages/backup/markdown.js'
import { acquireWriter } from '../packages/backup/lock.js'
import { connect, file, migrate } from '../packages/database/index.js'
import type { Memory } from '../packages/memory/schema.js'
import { applyOwner, deleteEntity } from '../packages/sync/index.js'

type Db = ReturnType<typeof connect>['db']
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memrova-markdown-'))
  roots.push(root)
  const home = join(root, 'server')
  migrate(home, ['alpha', 'beta'])
  return { root, home, target: join(root, 'view') }
}
function source(db: Db, stream: string, key: string, branch = 'main', base_rev: number | null = null) {
  const id = key.repeat(64)
  const result = applyOwner(db, stream, {
    entity_id: id,
    op_id: key + '-message-' + base_rev,
    type: 'message.put',
    base_rev,
    payload: {
      id,
      source: 'fixture',
      profile: 'demo',
      conversation_id: id,
      native_id: id,
      native_key: id,
      kind: 'text',
      seq: 1,
      role: 'user',
      occurred_at: '2026-01-01T01:00:00.000Z',
      origin_type: 'export',
      redacted_text: base_rev ? 'Replacement transcript excluded' : 'Original transcript excluded',
      branch,
    },
  })
  expect(result.outcome).toBe('applied')
  return id
}
function remember(
  db: Db,
  stream: string,
  id: string,
  evidence: string,
  body: string,
  extra: Partial<Memory> = {},
) {
  const payload: Memory = {
    kind: 'decision',
    status: 'unverified',
    evidence: [{ message_id: evidence }],
    body,
    branch: 'main',
    ...extra,
  }
  expect(
    applyOwner(db, stream, {
      entity_id: id,
      op_id: id + '-create',
      type: 'memory.create',
      base_rev: null,
      payload,
    }).outcome,
  ).toBe('applied')
  return payload
}
function update(db: Db, stream: string, id: string, payload: Memory, base_rev = 1) {
  return applyOwner(db, stream, {
    entity_id: id,
    op_id: 'update-' + payload.body[0] + '-' + id,
    type: 'memory.update',
    base_rev,
    payload,
  })
}

it('separates projects and categories and quotes potentially active markup', () => {
  const { home, target } = fixture()
  const stream = 'project:alpha'
  const global = connect(file(home), false).db
  const alpha = connect(file(home, 'alpha'), false).db
  const beta = connect(file(home, 'beta'), false).db
  const markup = [
    'Current decision text',
    '# New heading',
    '> escaping quote',
    '```',
    '<img src="https://synthetic.invalid/image.png">',
    '![external attachment](https://synthetic.invalid/attachment)',
    '[active link](javascript:alert(1))',
    'https://synthetic.invalid/plain',
  ]
  try {
    global
      .prepare('INSERT INTO owner VALUES(1,?,?)')
      .run(Buffer.from('SYNTHETIC-CREDENTIAL'), Buffer.from('SYNTHETIC-CREDENTIAL'))
    remember(global, 'global', 'global-only', source(global, 'global', 'b'), 'Global entry marker')
    const proof = source(alpha, stream, 'a')
    const decision = remember(alpha, stream, 'decision-one', proof, 'Superseded body marker')
    expect(
      update(alpha, stream, 'decision-one', {
        ...decision,
        body: markup.join('\r\n') + '\nEscaped terminal \u001b control',
        status: 'user_stated',
      }).revision,
    ).toBe(2)
    remember(alpha, stream, 'preference', proof, 'Current preference', {
      kind: 'preference',
      status: 'observed',
    })
    remember(alpha, stream, 'architecture', proof, 'Current architecture', {
      kind: 'architecture',
      status: 'inferred',
    })
    remember(alpha, stream, 'task', proof, 'Current task', { kind: 'task', lifecycle: 'blocked' })
    remember(beta, 'project:beta', 'beta-only', source(beta, 'project:beta', 'c'), 'Beta entry marker')
  } finally {
    for (const db of [global, alpha, beta]) db.close()
  }
  const cli = resolve('dist/apps/cli/index.js')
  const result = JSON.parse(
    execFileSync(
      process.execPath,
      [cli, 'export', 'markdown', '--home', home, '--target', target, '--json'],
      { encoding: 'utf8' },
    ),
  )
  expect(result).toMatchObject({
    format: 'markdown',
    streams: [{ stream: 'global' }, { stream }, { stream: 'project:beta' }],
  })
  expect(readdirSync(target).sort()).toEqual(['global', 'projects'])
  const directory = join(target, 'projects', 'alpha')
  expect(readdirSync(directory).sort()).toEqual([
    'architecture.md',
    'decisions.md',
    'preferences.md',
    'tasks.md',
  ])
  const decisions = readFileSync(join(directory, 'decisions.md'), 'utf8')
  expect(decisions).toContain('- Revision: 2')
  expect(decisions).toContain('- Status: User stated')
  expect(decisions).toContain('- Source message IDs: `' + 'a'.repeat(64) + '`')
  expect(decisions).toContain(markup.map((line) => '>     ' + line).join('\n'))
  expect(decisions).toContain('>     Escaped terminal \\u001b control')
  expect(decisions).not.toContain('\u001b')
  expect(
    decisions
      .split('\n')
      .filter((line) => /<img|https:|javascript:|```/.test(line))
      .every((line) => line.startsWith('>     ')),
  ).toBe(true)
  for (const marker of [
    'Superseded body marker',
    'Original transcript excluded',
    'Global entry marker',
    'Beta entry marker',
    'SYNTHETIC-CREDENTIAL',
  ])
    expect(decisions).not.toContain(marker)
  expect(readFileSync(join(directory, 'preferences.md'), 'utf8')).toContain('Current preference')
  expect(readFileSync(join(directory, 'architecture.md'), 'utf8')).toContain('- Status: Inferred')
  expect(readFileSync(join(directory, 'tasks.md'), 'utf8')).toContain('- Lifecycle: blocked')
  expect(readFileSync(join(target, 'global', 'decisions.md'), 'utf8')).toContain('Global entry marker')
  expect(readFileSync(join(target, 'projects', 'beta', 'decisions.md'), 'utf8')).toContain(
    'Beta entry marker',
  )
  if (process.platform !== 'win32') {
    expect(lstatSync(target).mode & 0o777).toBe(0o700)
    expect(lstatSync(join(directory, 'decisions.md')).mode & 0o777).toBe(0o600)
  }
})

it('omits deleted, expired, outdated and conflicted data and excludes unauthorized destinations', () => {
  const { root, home, target } = fixture()
  const stream = 'project:alpha'
  const db = connect(file(home, 'alpha'), false).db
  try {
    const proof = source(db, stream, 'a')
    const deleted = source(db, stream, 'b')
    const stale = source(db, stream, 'c')
    const conflicted = source(db, stream, 'd')
    const wrongBranch = source(db, stream, 'e', 'other')
    remember(db, stream, 'valid', proof, 'Visible entry')
    remember(db, stream, 'deleted', deleted, 'Hidden deleted source')
    remember(db, stream, 'stale', stale, 'Hidden stale source')
    remember(db, stream, 'source-conflict', conflicted, 'Hidden conflicting source')
    remember(db, stream, 'wrong-branch', wrongBranch, 'Hidden branch mismatch')
    remember(db, stream, 'scoped', proof, 'Hidden device scope', { device: 'sample' })
    remember(db, stream, 'worktree', proof, 'Hidden worktree scope', { worktree: 'sample' })
    remember(db, stream, 'expired', proof, 'Hidden expired', { expires_at: '2000-01-01T00:00:00.000Z' })
    remember(db, stream, 'outdated', proof, 'Hidden outdated', { status: 'outdated' })
    const conflict = remember(db, stream, 'conflict', proof, 'Hidden old version')
    expect(update(db, stream, 'conflict', { ...conflict, body: 'Hidden newer version' }).outcome).toBe(
      'applied',
    )
    expect(update(db, stream, 'conflict', { ...conflict, body: 'Variant content' }).outcome).toBe('conflict')
    deleteEntity(db, stream, deleted)
    source(db, stream, 'c', 'main', 1)
    db.prepare('UPDATE sync_heads SET conflicted=1 WHERE stream=? AND entity_id=?').run(stream, conflicted)
  } finally {
    db.close()
  }
  const release = acquireWriter(home)
  try {
    expect(() => exportMarkdown(home, target)).toThrow('Storage is in use')
    expect(existsSync(target)).toBe(false)
  } finally {
    release()
  }
  expect(() => exportMarkdown(home, join(home, 'inside'))).toThrow('outside')
  const existing = join(root, 'existing')
  mkdirSync(existing)
  writeFileSync(join(existing, 'preserve'), 'keep')
  expect(() => exportMarkdown(home, existing)).toThrow()
  expect(readFileSync(join(existing, 'preserve'), 'utf8')).toBe('keep')
  exportMarkdown(home, target)
  const decisions = readFileSync(join(target, 'projects', 'alpha', 'decisions.md'), 'utf8')
  expect(decisions).toContain('Visible entry')
  expect(decisions).not.toMatch(/Hidden|Variant content/)
})
