import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { documentLinks } from './doc-links.mjs'
import { checkCompiledFiles } from './compiled-files.mjs'

test('packing rejects leftover compiler output while allowing hashed browser assets', () => {
  const present = (path) => path === 'packages/adapters/current.ts'
  const prefix = 'dist/packages/adapters/'
  checkCompiledFiles(
    [prefix + 'current.js', prefix + 'current.d.ts', 'dist/apps/web/dist/assets/index-a.js'],
    present,
  )
  for (const extension of ['js', 'd.ts']) {
    assert.throws(
      () => checkCompiledFiles([prefix + 'removed.' + extension], present),
      /Missing TypeScript source/,
    )
  }
})

test('links to repository-only sources are checked in Git and excluded from package requirements', () => {
  const prose =
    '[Code](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/a.ts) [File](../b.md#test)'
  const list = (packaged) => [...documentLinks('docs/file.md', prose, packaged)].map((link) => link.resolved)
  assert.deepEqual(list(false), ['tests/a.ts', 'b.md'])
  assert.deepEqual(list(true), ['b.md'])
})

const check = fileURLToPath(new URL('./public-check.mjs', import.meta.url))

test('README chart links include both the mobile source and the default image', () => {
  const picture = '<source media="(max-width: 720px)" srcset="./compact.svg"><img src="./wide.svg">'
  for (const packaged of [true, false]) {
    const links = [...documentLinks('README.md', picture, packaged)]
    assert.deepEqual(
      links.map((link) => link.resolved),
      ['compact.svg', 'wide.svg'],
    )
  }
})

function run(files = {}) {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'memrova-public-'))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  const options = {
    cwd: dir.path,
    encoding: 'utf8',
    env: {
      ...env,
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  }
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], options)
  git('init', '-q')
  const instructions = ['pnpm demo', 'pnpm build', 'pnpm check']
    .map((command) => ['```sh', command, '```'].join('\n'))
    .join('\n')
  for (const [file, text] of Object.entries({
    'README.md': instructions + '\n[Usage](docs/guide.md#start-here)',
    'README.ru.md': instructions + '\n## Демонстрация\n<a href="#демонстрация">Начать</a>',
    'docs/guide.md': '## Start here!\n## Start here!\n[Second](#start-here-1)',
    'examples/systemd/telegram.env.example':
      'MEMROVA_TELEGRAM_BOT_TOKEN=\nMEMROVA_TELEGRAM_OWNER_ID=\nMEMROVA_TELEGRAM_NOTIFICATIONS=false\n',
    ...files,
  })) {
    const path = join(dir.path, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  git('add', '-f', '--', '.')
  const result = spawnSync(process.execPath, [check], options)
  assert.ifError(result.error)
  return { status: result.status, output: result.stdout + result.stderr }
}

test('public files support relative, repeated and Russian headings and ignore fenced examples', () => {
  const result = run({ 'more.md': '```md\n[Example](missing.md#sample)\n```' })
  assert.equal(result.status, 0, result.output)
})

test('a renamed heading, even when present inside a code block, cannot satisfy a link', () => {
  const result = run({ 'docs/guide.md': '## New title\n```md\n## Start here\n```' })
  assert.equal(result.status, 1)
  assert.match(result.output, /README\.md.*docs\/guide\.md#start-here/)
})

test('private file types and template changes fail without exposing their contents', () => {
  const marker = 'synthetic-only-value-001'
  const paths = ['profile.s3.json', 'home/.envrc', 'cache.sqlite-wal', 'data.db-journal', 'bot.env.bak']
  const result = run({
    ...Object.fromEntries(paths.map((path) => [path, marker])),
    'notes.txt': 'BOT_TOKEN=' + marker,
  })
  assert.equal(result.status, 1)
  for (const path of [...paths, 'notes.txt']) assert.ok(result.output.includes(path), path)
  assert.ok(!result.output.includes(marker))
  const template = run({ 'examples/systemd/telegram.env.example': 'OTHER=' + marker })
  assert.equal(template.status, 1)
  assert.ok(!template.output.includes(marker))
})
