import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { verifyTransition } from './installed-rollback.mjs'

// Use a disposable consumer outside the checkout. npm run exercises the generated CLI shim on each OS.
export function verifyInstall(work, archive, sha512, previous) {
  const cwd = join(work, 'consumer')
  const home = join(work, 'profile')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, scripts: { cli: 'memrova' } }))
  const env = {
    ...process.env,
    HOME: work,
    USERPROFILE: work,
    XDG_CONFIG_HOME: work,
    MEMROVA_HOME: home,
    npm_config_userconfig: join(work, '.npmrc'),
    npm_config_cache: join(work, 'cache'),
  }
  const options = { cwd, env, encoding: 'utf8', timeout: 120_000 }
  const npm = process.env.npm_execpath
  const run = (...args) => execFileSync(process.execPath, args, options)
  const change = (...args) => run(npm, ...args, '--ignore-scripts', '--no-audit', '--no-fund')
  const command = (root, ...args) => [npm, 'run', '--silent', 'cli', '--', ...args, '--home', root, '--json']
  const cli = (...args) => JSON.parse(run(...command(home, ...args)))
  const bin = join(cwd, 'node_modules', '.bin', process.platform === 'win32' ? 'memrova.cmd' : 'memrova')
  function install(tarball, expected, ...flags) {
    change('install', '--save-exact', '--include=optional', tarball, ...flags)
    const lock = JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8'))
    assert.equal(lock.packages['node_modules/memrova'].integrity, 'sha512-' + expected)
    assert(existsSync(bin))
    // Load native modules in a child so Windows can remove the library after the check.
    run(
      '-e',
      "require('node:assert/strict').equal(typeof require('@napi-rs/keyring').AsyncEntry, 'function')",
    )
  }
  install(archive, sha512)
  const first = cli('migrate', 'atlas', 'bravo')
  assert.equal(first.initialized, true)
  assert.equal(first.fts5, true)
  assert.equal(first.vectorVersion, 'v0.1.9')
  assert.deepEqual(
    first.databases.map((d) => d.id),
    [null, 'atlas', 'bravo'],
  )
  const atlas = join(home, 'projects', 'atlas.db')
  const files = [join(home, 'global.db'), atlas, join(home, 'projects', 'bravo.db')]
  const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
  const db = new DatabaseSync(atlas)
  try {
    db.exec(`INSERT INTO messages(stream,id,conversation_id,seq,redacted_text)
      VALUES('project:atlas','item','thread',1,'releasefixture')`)
  } finally {
    db.close()
  }
  const before = files.map(hash)
  change('uninstall', 'memrova', '--offline')
  assert(!existsSync(bin))
  assert(!existsSync(join(cwd, 'node_modules', 'memrova')))
  assert.deepEqual(files.map(hash), before)
  const installCandidate = () => install(archive, sha512, '--offline')
  installCandidate()
  assert.deepEqual(files.map(hash), before)
  const status = cli('status')
  assert.deepEqual(
    status.databases,
    first.databases.map((d) => ({ ...d, messages: d.id === 'atlas' ? 1 : 0 })),
  )
  assert.equal(status.vectorVersion, first.vectorVersion)
  const restored = new DatabaseSync(atlas, { readOnly: true })
  try {
    assert.equal(
      restored.prepare("SELECT count(*) n FROM messages_fts WHERE messages_fts MATCH 'releasefixture'").get()
        .n,
      1,
    )
  } finally {
    restored.close()
  }

  const future = join(work, 'future')
  mkdirSync(future)
  const file = join(future, 'global.db')
  copyFileSync(files[0], file)
  const newer = new DatabaseSync(file)
  newer.exec(`PRAGMA user_version=${first.databases[0].version + 1}`)
  newer.close()
  const original = hash(file)
  const rejected = spawnSync(process.execPath, command(future, 'migrate'), options)
  assert.equal(rejected.status, 1, rejected.stderr)
  assert.match(rejected.stderr, /Operation failed/)
  assert.equal(hash(file), original)
  console.log(
    process.platform,
    process.arch,
    'install, offline reinstall, isolated search and schema refusal passed',
  )
  if (previous) {
    const priorIntegrity = createHash('sha512').update(readFileSync(previous)).digest('base64')
    assert.notEqual(priorIntegrity, sha512, 'Use a distinct schema 4 package')
    const installBase = () => install(previous, priorIntegrity, '--offline')
    verifyTransition({ work, options, run, command, installBase, installCandidate })
  }
}
