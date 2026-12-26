// Optional offline interoperability check. Install the two documented npm
// packages in an isolated folder and pass its absolute path as argv[2].
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { scanLog } from '../dist/packages/adapters/index.js'

if (!process.argv[2]) throw Error('Pass the isolated SDK and CLI install directory')
const base = resolve(process.argv[2])
const require = createRequire(join(base, 'package.json'))
const scratch = mkdtempSync(join(tmpdir(), 'memrova-check-'))
const root = join(scratch, 'project')
const cache = new DatabaseSync(':memory:')
const sid = '11111111-2222-4333-a444-555555555555'
const id1 = '11111111-2222-4333-a444-555555555556'
const id2 = '11111111-2222-4333-a444-555555555557'
const timestamp = '2026-01-01T12:00:00.000Z'

const opts = { profile: 'fixture', project: 'demo', root, importExisting: true }
const isolated = {
  HOME: scratch,
  CLAUDE_CONFIG_DIR: join(scratch, '.claude'),
  CODEX_HOME: join(scratch, '.codex'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  PATH: process.env.PATH,
}
const run = (binary, ...args) =>
  execFileSync(binary, args, { cwd: root, env: isolated, encoding: 'utf8' }).trim()
const check = (source, directory, file, rows) => {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, file)
  writeFileSync(path, rows.map((row) => JSON.stringify(row) + '\n').join(''))
  const messages = []
  const report = scanLog(cache, { ...opts, path, source }, (m) => {
    messages.push(m)
  })
  assert.equal(report.added, 2)
  assert.deepEqual(
    messages.map((m) => m.redacted_text),
    ['synthetic', 'synthetic reply'],
  )
}

try {
  mkdirSync(root)
  const codexVersion = run('codex', '--version')
  console.log(codexVersion)
  assert.equal(codexVersion, 'codex-cli 0.172.0-alpha.2')
  check(
    'codex',
    join(isolated.CODEX_HOME, 'sessions', '2026', '01', '01'),
    'rollout-2026-01-01T12-00-00-' + sid + '.jsonl',
    [
      {
        timestamp,
        type: 'session_meta',
        payload: {
          id: sid,
          cwd: root,
          originator: 'codex_cli_rs',
          source: 'cli',
          cli_version: '0.172.0-alpha.2',
          timestamp,
        },
      },
      {
        timestamp,
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'synthetic' }] },
      },
      {
        timestamp,
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'synthetic reply' }],
        },
      },
    ],
  )
  const dryRun = JSON.parse(run('codex', 'migrate-rollouts', '--thread', sid, '--json'))
  assert.equal(dryRun.outcomes.length, 1)
  assert.equal(dryRun.outcomes[0].thread_id, sid)
  assert.equal(dryRun.outcomes[0].status, 'eligible')
  console.log('Codex legacy rollout eligible (dry run). Memrova read two messages.')

  const cli = join(base, 'node_modules', '@anthropic-ai', 'claude-code-linux-x64', 'claude')
  const claudeVersion = run(cli, '--version')
  console.log(claudeVersion)
  assert.equal(claudeVersion, '2.1.358 (Claude Code)')
  Object.assign(process.env, isolated)
  const { getSessionMessages } = await import(
    pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href
  )
  check(
    'claude-code',
    join(isolated.CLAUDE_CONFIG_DIR, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-')),
    sid + '.jsonl',
    [
      {
        sessionId: sid,
        cwd: root,
        type: 'user',
        uuid: id1,
        parentUuid: null,
        timestamp,
        message: { role: 'user', content: 'synthetic' },
      },
      {
        sessionId: sid,
        cwd: root,
        type: 'assistant',
        uuid: id2,
        parentUuid: id1,
        timestamp,
        message: { role: 'assistant', content: [{ type: 'text', text: 'synthetic reply' }] },
      },
    ],
  )
  const messages = await getSessionMessages(sid, { dir: root })
  assert.deepEqual(
    messages.map((m) => m.uuid),
    [id1, id2],
  )
  console.log('Claude Agent SDK and Memrova each read two synthetic messages.')
} finally {
  cache.close()
  rmSync(scratch, { recursive: true, force: true })
}
