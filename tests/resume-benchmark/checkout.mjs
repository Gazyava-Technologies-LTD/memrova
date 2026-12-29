// Compare a complete path checklist with the file review that the startup hook actually sends.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cache, sink } from '../../dist/apps/daemon/cache.js'
import { action } from '../../dist/apps/daemon/actions.js'
import { recoveryQueue } from '../../dist/apps/daemon/recovery.js'
import { scanLog } from '../../dist/packages/adapters/index.js'
import { pull, push, sync } from '../../dist/packages/sync/index.js'
import workflow from './workflow.json' with { type: 'json' }

using scratch = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), 'memrova-checkout-'))
const base = scratch.path
const branch = 'feature/export'
const stream = 'project:demo'
const profile = 'fixture'
const names = [
  'archive',
  'cursor',
  'decoder',
  'encoder',
  'events',
  'format',
  'reader',
  'records',
  'schema',
  'stream',
  'validate',
  'writer',
]
const paths = names.map((name) => 'src/' + name + '.ts')
const sender = join(base, 'sender')
const receiver = join(base, 'receiver')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
Object.assign(env, {
  HOME: base,
  XDG_CONFIG_HOME: base,
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z',
  GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
})
Object.keys(process.env)
  .filter((k) => k.startsWith('GIT_'))
  .forEach((k) => delete process.env[k])
Object.assign(process.env, env)
function git(root, ...args) {
  assert(root === sender || root === receiver)
  return execFileSync('git', ['-C', root, ...args], { env, input: '', encoding: 'utf8' }).trim()
}
const content = (name, version) => 'export const ' + name + ' = ' + version + '\n'
for (const dir of [sender, receiver]) {
  mkdirSync(join(dir, 'src'), { recursive: true })
  git(dir, 'init', '--template=', '-q', '-b', branch)
  const tree = git(dir, 'write-tree')
  git(dir, 'update-ref', 'HEAD', git(dir, 'commit-tree', tree, '-m', 'Synthetic base'))
}
assert.equal(git(sender, 'rev-parse', 'HEAD'), git(receiver, 'rev-parse', 'HEAD'))
for (const [i, path] of paths.entries()) writeFileSync(join(sender, path), content(names[i], 2))
const a = cache(join(base, 'a')),
  b = cache(join(base, 'b')),
  server = cache(join(base, 'server'))
try {
  const queue = recoveryQueue(a, { root: sender, stream, local: false }, profile, sink(a, stream, false))
  const path = join(base, 'source.jsonl')
  const rows = ['Finish streaming the export.', 'The local changes are ready for a second checkout.']
  writeFileSync(
    path,
    rows
      .map((content, i) =>
        JSON.stringify({
          type: i ? 'assistant' : 'user',
          sessionId: 'demo',
          uuid: i ? 'reply' : 'request',
          parentUuid: i ? 'request' : undefined,
          gitBranch: branch,
          cwd: sender,
          timestamp: new Date().toISOString(),
          message: { content },
        }),
      )
      .join('\n') + '\n',
  )
  const found = await scanLog(
    a,
    {
      root: sender,
      path,
      profile,
      source: 'claude-code',
      project: 'demo',
      importExisting: true,
      rescan: true,
    },
    queue.accept,
  )
  assert.equal(found.added, 2)
  assert.deepEqual(queue.flush(), { queued: 1, skipped: 0, failed: 0 })
  const reconcile = (db) =>
    sync(db, stream, { pull: async (q) => pull(server, q), push: async (p) => push(server, 'A', p) })
  assert.equal((await reconcile(a)).applied, 3)
  await reconcile(b)
  const ws = { root: receiver, stream, local: false }
  const [checkpoint] = action(b, ws, 'handoff_get', {}).result
  assert.deepEqual(checkpoint.payload.dirty_paths.toSorted(), paths.toSorted())
  assert.equal(Object.keys(checkpoint.payload.dirty_hashes).length, paths.length)
  function inspect() {
    const result = action(b, ws, 'context_hook', {}).result
    assert.equal(result.state, 'resume')
    const block = result.text
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line))
    const entry = block.find((x) => x.file_review)
    const listed = block.flatMap((x) => x.file_review ?? x.additional_file_review ?? [])
    assert.equal(entry.files_requiring_review, listed.length)
    assert.equal(entry.warnings.includes('dirty_files_require_review'), listed.length > 0)
    assert(!entry.warnings.includes('head_unconfirmed'))
    return listed
  }
  const scores = {
    paths: paths.length,
    checks: 0,
    missing: { count: 0, hits: [0, 0] },
    different: { count: 0, hits: [0, 0] },
    unchanged: 0,
    afterTransfer: 0,
  }
  const copy = (i) => writeFileSync(join(receiver, paths[i]), readFileSync(join(sender, paths[i])))
  paths.forEach((_, i) => copy(i))
  for (const [i, missing] of paths.entries()) {
    const stale = (i + 1) % paths.length
    unlinkSync(join(receiver, missing))
    writeFileSync(join(receiver, paths[stale]), content(names[stale], 1))
    const list = paths.filter((name) => !existsSync(join(receiver, name)))
    assert.deepEqual(list, [missing])
    // A reviewer with both copies can also detect the difference by comparing bytes.
    const changed = paths.filter((name) => {
      if (list.includes(name)) return false
      const source = readFileSync(join(sender, name))
      const target = readFileSync(join(receiver, name))
      assert.equal(source.length, target.length)
      return !source.equals(target)
    })
    assert.deepEqual(changed, [paths[stale]])
    const expected = [
      { path: missing, reason: 'missing' },
      { path: paths[stale], reason: 'different' },
    ]
    const issues = inspect()
    assert.deepEqual(issues, expected)
    scores.checks++
    // Columns follow the chart legend, starting with the existence check.
    for (const { path, reason } of expected) {
      scores[reason].count++
      if (list.includes(path)) scores[reason].hits[0]++
      if (issues.some((issue) => issue.path === path && issue.reason === reason)) scores[reason].hits[1]++
    }
    scores.unchanged += paths.length - list.length - changed.length
    copy(i)
    copy(stale)
    assert.deepEqual(inspect(), [])
    scores.afterTransfer++
  }
  git(receiver, 'symbolic-ref', 'HEAD', 'refs/heads/another-task')
  assert.equal(action(b, ws, 'context_hook', {}).result.state, 'no-task')
  assert.deepEqual(scores, workflow.checkout)
  console.log(JSON.stringify(scores))
} finally {
  a.close()
  b.close()
  server.close()
}
