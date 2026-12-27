import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

const work = process.argv[2]
assert.match(work, /^\/tmp\/memrova-lifecycle\.[A-Za-z0-9]+$/)
assert.equal(process.env.HOME, join(work, 'home'))
const prefix = join(work, 'installed')
const serverHome = join(work, 'server')
const clientHome = join(work, 'device')
const projectRoot = join(work, 'project')
const project = 'fixture'
const stream = `project:${project}`
const revision = Object.fromEntries(
  ['base', 'candidate'].map((label) => [
    label,
    {
      archive: readFileSync(join(work, label, 'archive-path'), 'utf8').trim(),
      reference: join(work, label, 'reference'),
    },
  ]),
)
const packageRoot = (location) => join(location, 'node_modules', 'memrova')
const cliPath = (location) => join(location, 'node_modules', '.bin', 'memrova')
const load = (location, file) => import(pathToFileURL(join(packageRoot(location), 'dist', file)))
const sha = (algorithm, bytes, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding)
const cli = (home, ...args) =>
  JSON.parse(
    execFileSync(cliPath(prefix), [...args, '--home', home, '--root', projectRoot, '--json'], {
      encoding: 'utf8',
      timeout: 15_000,
    }),
  )

function npm(command, ...args) {
  execFileSync(
    process.execPath,
    [
      '/tools/npm/bin/npm-cli.js',
      command,
      ...args,
      '--prefix',
      prefix,
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ],
    { stdio: 'inherit', timeout: 25_000 },
  )
}

function verifyPackage(location, archive) {
  const lock = JSON.parse(readFileSync(join(location, 'package-lock.json'), 'utf8'))
  assert.equal(
    lock.packages['node_modules/memrova'].integrity,
    'sha512-' + sha('sha512', readFileSync(archive), 'base64'),
  )
  for (const file of [
    'dist/apps/cli/index.js',
    'dist/apps/server/index.js',
    'dist/packages/sdk/index.js',
    'dist/apps/web/dist/index.html',
  ]) {
    const archived = execFileSync('tar', ['-xOzf', archive, 'package/' + file])
    assert.deepEqual(readFileSync(join(packageRoot(location), file)), archived)
  }
}

function install(label) {
  npm('install', '--save-exact', revision[label].archive)
  verifyPackage(prefix, revision[label].archive)
  assert.ok(existsSync(cliPath(prefix)))
}

const protectedFiles = [
  join(serverHome, 'global.db'),
  join(serverHome, 'projects', `${project}.db`),
  join(clientHome, 'cache.db'),
]
const hashes = () => protectedFiles.map((path) => sha('sha256', readFileSync(path)))
const labels = ['original', 'upgrade']
const marker = (id) => `Lifecycletest ${id}`

// Every phase starts a fresh process so reinstalling at the same path cannot reuse JS modules.
async function exercise(phase) {
  const initial = phase === 'baseline'
  const upgrading = phase === 'upgrade'
  const count = initial ? 1 : 2
  const reference = revision[initial ? 'candidate' : 'base'].reference
  const { setup } = await load(prefix, 'apps/server/auth.js')
  const { start } = await load(prefix, 'apps/server/index.js')
  const { cache } = await load(prefix, 'apps/daemon/cache.js')
  const { sync } = await load(prefix, 'packages/sync/index.js')
  const { Client } = await load(prefix, 'packages/sdk/index.js')
  const { Client: ReferenceClient } = await load(reference, 'packages/sdk/index.js')
  const statePath = join(work, 'fixture.json')
  const state = initial ? { password: randomUUID() } : JSON.parse(readFileSync(statePath, 'utf8'))
  const report = cli(serverHome, 'migrate', project)
  assert.equal(report.initialized, true)
  assert.equal(report.fts5, true)
  assert.match(report.vectorVersion, /^v\d+\.\d+\.\d+$/)
  assert.deepEqual(
    report.databases.map(({ id }) => id),
    [null, project],
  )
  const schemas = report.databases.map(({ version }) => version)
  if (initial) {
    state.schemas = schemas
    assert.equal((await setup(serverHome, state.password)).created, true)
  } else {
    assert.deepEqual(
      schemas,
      state.schemas,
      'This rehearsal supports rollback between equal database schemas',
    )
  }

  const require = createRequire(join(packageRoot(prefix), 'package.json'))
  const { AsyncEntry } = require('@napi-rs/keyring')
  assert.ok(process.report.getReport().sharedObjects.some((path) => /keyring.*linux-x64.*\.node$/.test(path)))
  const running = await start({ home: serverHome, web: true }, '127.0.0.1', 0)
  try {
    const anonymous = new Client(running.url)
    const owner = await anonymous.login(state.password)
    assert.deepEqual(await owner.request('/v1/projects'), [project])
    if (initial) {
      const { code } = await owner.request('/v1/pairings', {})
      state.token = (await anonymous.claim('Lifecycle fixture', code)).token
    }
    if (process.env.LIFECYCLE_KEYRING) {
      const entry = new AsyncEntry('memrova-lifecycle', 'fixture', { linux: { store: 'secret-service' } })
      if (initial) await entry.setPassword(state.token)
      assert.equal(await entry.getPassword(), state.token)
    }
    const client = new Client(running.url, state.token)
    const peer = new ReferenceClient(running.url, state.token)
    const caps = await peer.capabilities()
    assert.match(caps.protocol, /^\d+$/)
    assert.equal((await client.capabilities()).protocol, caps.protocol)
    if (!initial) assert.equal(caps.protocol, state.protocol)
    state.protocol = caps.protocol
    const rejected = await fetch(running.url + '/v1/capabilities', {
      headers: {
        'x-memrova-protocol': String(Number(caps.protocol) + 1),
        authorization: `Bearer ${state.token}`,
      },
    })
    assert.equal(rejected.status, 409)
    assert.equal((await rejected.json()).code, 'unsupported_protocol')
    assert.match(await (await fetch(running.url)).text(), /Memrova/)

    if (initial || upgrading) {
      const id = labels[Number(upgrading)]
      const file = join(work, `${id}.jsonl`)
      writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          conversation_id: 'lifecycle',
          message_id: id,
          role: 'user',
          timestamp: '2026-01-01T00:00:00Z',
          text: marker(id),
          branch: 'main',
        }) + '\n',
      )
      const args = [
        'import',
        '--source',
        'generic',
        '--path',
        file,
        '--profile',
        'fixture',
        '--project',
        project,
        '--consent',
      ]
      assert.equal(cli(clientHome, ...args).added, 1)
      assert.equal(cli(clientHome, ...args).known, 1)
    }

    const db = cache(clientHome)
    try {
      const synced = await sync(db, stream, client)
      assert.equal(synced.pending, 0)
      assert.equal(synced.applied, Number(initial || upgrading))
      assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n, count)
      assert.deepEqual(
        (await peer.search(stream, { branch: 'main', query: 'Lifecycletest' })).messages
          .map(({ redacted_text }) => redacted_text)
          .sort(),
        labels.slice(0, count).map(marker),
      )
    } finally {
      db.close()
    }
    writeFileSync(statePath, JSON.stringify(state))
    const records = count === 1 ? '1 searchable record' : `${count} searchable records`
    const keyring = process.env.LIFECYCLE_KEYRING
      ? initial
        ? 'Secret Service write and read.'
        : 'Secret Service read.'
      : 'keyring addon loaded.'
    console.log(
      `${phase}: SQLite ${report.sqlite}, sqlite-vec ${report.vectorVersion}, schema ${schemas.join('/')}, ` +
        `protocol ${caps.protocol}, ${records}, HTTP 409 for a mismatched protocol, ${keyring}`,
    )
  } finally {
    await running.app.close()
  }
}

function rejectFutureSchema() {
  const future = join(work, 'future-copy')
  cpSync(serverHome, future, { recursive: true })
  const file = join(future, 'global.db')
  const db = new DatabaseSync(file)
  const previous = db.prepare('PRAGMA user_version').get().user_version
  db.exec(`PRAGMA user_version=${previous + 1}`)
  db.close()
  const before = sha('sha256', readFileSync(file))
  for (const { reference } of Object.values(revision)) {
    const result = spawnSync(
      cliPath(reference),
      ['migrate', '--home', future, '--root', projectRoot, '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(result.status, 1, result.stderr)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /Operation failed/)
    assert.equal(sha('sha256', readFileSync(file)), before)
  }
  const inspected = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(inspected.prepare('PRAGMA user_version').get().user_version, previous + 1)
    assert.equal(inspected.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  } finally {
    inspected.close()
  }
  console.log(`Both packages rejected schema ${previous + 1} and preserved the database bytes.`)
}

if (process.argv[3]) {
  await exercise(process.argv[3])
} else {
  const all = Object.values(revision)
  assert.notEqual(sha('sha256', readFileSync(all[0].archive)), sha('sha256', readFileSync(all[1].archive)))
  for (const [label, { archive, reference }] of Object.entries(revision)) {
    verifyPackage(reference, archive)
    console.log(`${label} archive SHA-256 ${sha('sha256', readFileSync(archive))}`)
  }
  mkdirSync(projectRoot)
  assert.ok(!existsSync(prefix))
  const run = (phase) =>
    execFileSync(process.execPath, [new URL(import.meta.url).pathname, work, phase], {
      stdio: 'inherit',
      timeout: 30_000,
    })
  install('base')
  run('baseline')
  install('candidate')
  run('upgrade')
  let collectors
  if (process.env.LIFECYCLE_COLLECTORS === '1') {
    const { installedCollectors } = await import('./multi-source.mjs')
    collectors = await installedCollectors(cliPath(prefix))
    protectedFiles.push(collectors.database)
  }
  install('base')
  run('rollback')
  await collectors?.rollback()
  rejectFutureSchema()
  const before = hashes()
  npm('uninstall', 'memrova')
  assert.equal(lstatSync(cliPath(prefix), { throwIfNoEntry: false }), undefined)
  assert.equal(lstatSync(packageRoot(prefix), { throwIfNoEntry: false }), undefined)
  assert.deepEqual(hashes(), before)
  console.log(`Package removal left all ${protectedFiles.length} profile databases byte-for-byte unchanged.`)
  install('candidate')
  run('reinstall')
  await collectors?.reinstall()
}
