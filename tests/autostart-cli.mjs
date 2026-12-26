import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.platform !== 'linux') process.exit(0)
const cli = resolve('dist/apps/cli/index.js')
const base = mkdtempSync(join(tmpdir(), 'memrova-unit-'))
const profile = join(base, 'test profile')
const root = join(base, 'test root')
const home = join(base, 'test home')
const unit = join(base, 'memrova.service')
const args = [
  '--home',
  home,
  '--project',
  'demo',
  '--root',
  root,
  '--path',
  unit,
  '--local',
  '--source',
  'claude-code',
  '--profile',
  'fixture',
  '--profile-path',
  profile,
  '--auto-checkpoint',
]
function command(action, extra = [], ok = true) {
  const child = spawnSync(process.execPath, [cli, 'autostart', action, ...args, ...extra, '--json'], {
    cwd: base,
    env: { HOME: base, PATH: process.env.PATH },
    encoding: 'utf8',
    timeout: 12000,
  })
  assert.equal(child.error, undefined)
  if (!ok) {
    assert.notEqual(child.status, 0)
    return
  }
  assert.equal(child.status, 0, child.stderr)
  return JSON.parse(child.stdout)
}
try {
  mkdirSync(profile)
  mkdirSync(root)
  command('apply', ['--consent'], false)
  const plan = command('plan')
  assert.equal(plan.status, 'add')
  assert(!existsSync(unit))
  assert.equal(command('apply').changed, true)
  assert.equal(readFileSync(unit, 'utf8'), plan.content)
  assert(plan.content.includes('--auto-checkpoint') && plan.content.includes(profile))
  assert.equal(command('apply').changed, false)
  assert.equal(command('verify').verified, true)
  assert.equal(command('uninstall').changed, true)
  assert.equal(command('uninstall').changed, false)
  command('apply')
  appendFileSync(unit, '# another application\n')
  assert.equal(command('verify').verified, false)
  command('uninstall', [], false)
  assert(readFileSync(unit, 'utf8').includes('another application'))
  assert(!existsSync(home))
  console.log('CLI planned and managed a disposable systemd user unit and preserved external edits.')
} finally {
  rmSync(base, { recursive: true, force: true })
}
