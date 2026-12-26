import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkCodexDiscovery } from './codex-discovery.mjs'
import { fileURLToPath } from 'node:url'
import { register } from '../dist/packages/registration/index.js'

if (!process.argv[2]) throw Error('Pass the isolated Claude Code CLI binary')
const claude = resolve(process.argv[2])
const base = mkdtempSync(join(tmpdir(), 'memrova-registration-harness-'))
const root = join(base, 'project')
const home = join(base, 'memrova')
const cli = fileURLToPath(new URL('../dist/apps/cli/index.js', import.meta.url))
const env = {
  PATH: process.env.PATH,
  HOME: join(base, 'home'),
  USERPROFILE: join(base, 'home'),
  CODEX_HOME: join(base, 'codex'),
  CLAUDE_CONFIG_DIR: join(base, 'claude'),
  XDG_CONFIG_HOME: join(base, 'config'),
  XDG_CACHE_HOME: join(base, 'cache'),
  XDG_DATA_HOME: join(base, 'data'),
  XDG_STATE_HOME: join(base, 'state'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
}
Object.assign(process.env, env)
const cmd = (name, args, cwd = root) => execFileSync(name, args, { env, cwd, encoding: 'utf8', timeout: 8000 })


try {
  for (const dir of [root, env.HOME, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) mkdirSync(dir)
  assert.equal(cmd('codex', ['--version']).trim(), 'codex-cli 0.172.0-alpha.2')
  assert.equal(cmd(claude, ['--version']).trim(), '2.1.358 (Claude Code)')
  const codexConfig = join(env.CODEX_HOME, 'config.toml')
  const original = '# Keep this comment\r\n[mcp_servers.foreign]\r\ncommand = "/bin/false"'
  writeFileSync(codexConfig, original)
  for (const [source, profilePath] of [['codex', env.CODEX_HOME], ['claude-code', env.CLAUDE_CONFIG_DIR]]) {
    const opts = { source, profilePath, root, home, cli }
    assert((await register('plan', opts)).changes.every(item => item.status === 'add'))
    assert.equal((await register('apply', opts)).changed, true)
    assert.equal((await register('apply', opts)).changed, false)
    if (source === 'codex') {
      const output = JSON.parse(cmd('codex', ['mcp', 'get', 'memrova', '--json']))
      assert.deepEqual(output.transport.args, [cli, 'mcp', '--home', home])
      const hook = await checkCodexDiscovery(root, env)
      console.log(`Codex discovered skill and SessionStart hook (trust ${hook.trustStatus}).`)
    } else {
      const output = cmd(claude, ['mcp', 'get', 'memrova'])
      assert.match(output, /Local config/)
      assert.match(output, /Connected/)
    }
    const verified = await register('verify', opts)
    assert.equal(verified.verified, true, JSON.stringify(verified))
    assert.equal((await register('uninstall', opts)).changed, true)
    assert.equal((await register('uninstall', opts)).changed, false)
    console.log(`${source}: accepted MCP configuration, verified stdio and hook project isolation, uninstalled.`)
  }
  assert.equal(readFileSync(codexConfig, 'utf8'), original)
} finally {
  rmSync(base, { recursive: true, force: true })
}
