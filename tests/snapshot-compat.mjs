// Exercise both directions with an independently built older v1 implementation.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const previous = resolve(process.argv[2])
const current = resolve('dist/apps/cli/index.js')
assert.notEqual(previous, current)
const root = mkdtempSync(join(tmpdir(), 'memrova-v1-compat-'))
function run(cli, home, ...args) {
  return JSON.parse(
    execFileSync(process.execPath, [cli, '--home', home, '--json', ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 15000,
    }),
  )
}
try {
  for (const [writer, reader, id] of [
    [previous, current, 'old'],
    [current, previous, 'new'],
  ]) {
    const home = join(root, id)
    const target = home + '-recovered'
    const archive = home + '.mrv'
    const journal = home + '-journal.mrv'
    const key = ['--key-file', home + '.key']
    run(writer, home, 'migrate', 'first', 'second')
    run(writer, home, 'backup', 'keygen', ...key)
    const manifest = run(writer, home, 'backup', 'create', '--path', archive, ...key)
    assert(readFileSync(archive).subarray(0, 17).equals(Buffer.from('MEMROVA-SEALED-1\n')))
    run(writer, home, 'backup', 'journal', '--path', journal, ...key)
    assert.deepEqual(run(reader, home, 'backup', 'verify', '--path', archive, ...key), manifest)
    assert.equal(
      run(reader, home, 'restore', '--path', archive, '--target', target, '--journal', journal, ...key)
        .databases,
      3,
    )
    assert.deepEqual(
      run(reader, target, 'status').databases.map((d) => d.id),
      [null, 'first', 'second'],
    )
  }
  console.log('Both CLI builds verified and restored each other’s v1 archives and deletion journals.')
} finally {
  rmSync(root, { force: true, recursive: true })
}
