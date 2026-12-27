import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'jsonc-parser'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { register } from '../packages/registration/index.js'

let base: string
let profilePath: string
let root: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'memrova-opencode-registration-'))
  root = join(base, 'project')
  profilePath = join(base, 'profile')
  await mkdir(root)
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

const options = (harnessVersion = '2.6.7') => ({
  source: 'opencode' as const,
  root,
  profilePath,
  home: join(base, 'data dir'),
  cli: join(base, "agent's CLI.js"),
  harnessVersion,
})

it.each(['1.19.6', '2.6.7'])(
  'installs only the native %s MCP entry and preserves the exact JSONC',
  async (version) => {
    const opts = options(version)
    const plan = await register('plan', opts)
    expect(plan.changes.map(({ status }) => status)).toEqual(['add', 'unsupported', 'unsupported'])
    expect(await readdir(base)).toEqual(['project'])

    await mkdir(profilePath)
    const file = join(profilePath, 'opencode.jsonc')
    const v2 = version === '2.6.7'
    const others =
      '{\r\n    // Keep this disabled server.\r\n    "other": {"type":"local","command":["/usr/bin/true"],"' +
      (v2 ? 'disabled":true' : 'enabled":false') +
      '},\r\n  }'
    const before =
      '\uFEFF{\r\n  // Keep the project preferences.\r\n  "username":"fixture // {text}",\r\n  "mcp":' +
      (v2 ? `{"servers":${others},"timeout":1400}` : others) +
      ',\r\n}\r\n'
    await writeFile(file, before)
    const applied = await register('apply', opts)
    expect(applied).toMatchObject({ changed: true, registered: true })
    if (!('backup' in applied) || !applied.backup) throw Error('Expected registration backup')
    expect(await readFile(join(applied.backup, 'opencode.jsonc'), 'utf8')).toBe(before)
    const content = await readFile(file, 'utf8')
    const config = parse(content.slice(1), [], { allowTrailingComma: true })
    const owned = v2 ? config.mcp.servers.memrova : config.mcp.memrova
    const command = [process.execPath, opts.cli, 'mcp', '--home', opts.home]
    expect(owned).toEqual(
      v2
        ? { type: 'local', command, disabled: false, protocol: 'legacy', codemode: false }
        : { type: 'local', command, enabled: true },
    )
    expect(content.startsWith('\uFEFF')).toBe(true)
    expect(content.replaceAll('\r\n', '')).not.toContain('\n')
    expect(await readdir(profilePath)).not.toContain('opencode.json')
    expect(await register('apply', opts)).toMatchObject({ changed: false, registered: true })

    const edits = (text: string) =>
      text.replace(
        '    // Keep this disabled server.',
        '    // The operator edited this comment.\r\n    // Keep this disabled server.',
      )
    await writeFile(file, edits(content))
    expect(await register('uninstall', opts)).toMatchObject({ changed: true, registered: false })
    expect(await readFile(file, 'utf8')).toBe(edits(before))
    expect(await register('uninstall', opts)).toMatchObject({ changed: false })
  },
)

it('preserves a separately configured server and refuses unmanaged and edited entries', async () => {
  const opts = options()
  await mkdir(profilePath)
  const file = join(profilePath, 'opencode.json')
  const sibling = join(profilePath, 'opencode.jsonc')
  const initial = '{"username":"fixture"}'
  const foreign = '{"mcp":{"servers":{"memrova":{"type":"local","command":["/usr/bin/true"]}}}}'
  await writeFile(file, initial)
  await writeFile(sibling, foreign)
  expect((await register('plan', opts)).changes[0]).toMatchObject({ path: sibling, status: 'conflict' })
  await expect(register('apply', opts)).rejects.toThrow('other OpenCode configuration')
  expect(await readFile(file, 'utf8')).toBe(initial)
  await writeFile(sibling, '{"username":"other"}\n')
  await register('apply', opts)
  const managed = await readFile(file, 'utf8')

  await expect(register('apply', options('1.19.6'))).rejects.toThrow('different OpenCode version')
  await expect(register('uninstall', options('1.19.6'))).rejects.toThrow('different OpenCode version')
  const edited = managed.replace('"disabled":false', '"disabled":true')
  await writeFile(file, edited)
  await expect(register('uninstall', opts)).rejects.toThrow('Owned MCP entry was edited')
  expect(await readFile(file, 'utf8')).toBe(edited)

  await writeFile(file, managed)
  await writeFile(sibling, foreign)
  expect(await register('verify', opts)).toMatchObject({ registered: false, verified: false })
  expect(await register('uninstall', opts)).toMatchObject({ changed: true })
  expect(await readFile(file, 'utf8')).toBe(initial)
  expect(await readFile(sibling, 'utf8')).toBe(foreign)
})

it('requires a verified version and leaves malformed or mismatched configurations alone', async () => {
  const opts = options()
  await expect(register('plan', { ...opts, harnessVersion: undefined })).rejects.toThrow('--harness-version')
  await expect(register('plan', options('2.5.0'))).rejects.toThrow('--harness-version')
  await expect(register('apply', { ...opts, home: join(base, '{env:FIXTURE}') })).rejects.toThrow(
    'configuration substitutions',
  )
  expect(await readdir(base)).toEqual(['project'])
  await mkdir(profilePath)
  const file = join(profilePath, 'opencode.json')
  for (const [invalid, error] of [
    ['{"mcp":{"servers":{"memrova":{},"memrova":{}}}}', 'Duplicate OpenCode MCP key memrova'],
    ['{"mcp":{"servers":[]}}', 'Expected an OpenCode MCP object'],
    ['{"mcp":', 'Invalid OpenCode JSON configuration'],
    ['{"mcp":{"legacy":{"type":"local","command":["/usr/bin/true"]}}}', 'different format'],
  ] as const) {
    await writeFile(file, invalid)
    await expect(register('apply', opts)).rejects.toThrow(error)
    expect(await readFile(file, 'utf8')).toBe(invalid)
    expect(await readdir(profilePath)).toEqual(['opencode.json'])
  }
})

it('removes its own new file and retains comments added in an introduced container', async () => {
  const opts = options()
  const file = join(profilePath, 'opencode.json')
  await register('apply', opts)
  await register('uninstall', opts)
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })

  await register('apply', opts)
  const installed = await readFile(file, 'utf8')
  const modified = installed.replace('"servers": {', '"servers": {\n      // Why this scope was chosen.')
  await writeFile(file, modified)
  await register('uninstall', opts)
  const remaining = await readFile(file, 'utf8')
  expect(remaining).toContain('// Why this scope was chosen.')
  expect(parse(remaining)).toEqual({ mcp: { servers: {} } })
})

const linux = it.runIf(process.platform === 'linux')
linux('pins the optional system plugin to an explicit model and detects config changes', async () => {
  const baseOpts = options('1.19.6')
  const opts = { ...baseOpts, startupHook: true, contextModel: 'fixture/fixture' }
  const file = join(profilePath, 'plugins', 'memrova.js')
  const plan = await register('plan', opts)
  expect(plan.changes[1]).toMatchObject({ feature: 'hook', path: file, status: 'add' })
  expect(await readdir(base)).toEqual(['project'])
  await register('apply', baseOpts)
  expect(await register('apply', opts)).toMatchObject({ changed: true })
  const expected = await readFile(file, 'utf8')
  expect(expected).toContain('experimental.chat.system.transform')
  expect(expected).toContain('fixture/fixture')
  expect(expected).not.toContain('shell: true')
  expect(await register('apply', opts)).toMatchObject({ changed: false })
  expect((await register('plan', baseOpts)).changes[1]?.status).toBe('present')
  await expect(register('apply', { ...opts, contextModel: 'different/model' })).rejects.toThrow(/model/)
  const edited = expected + '// manual changes\n'
  await writeFile(file, edited)
  expect(await register('verify', baseOpts)).toMatchObject({ verified: false })
  await expect(register('uninstall', baseOpts)).rejects.toThrow(/edited/)
  expect(await readFile(file, 'utf8')).toBe(edited)
  await writeFile(file, expected)
  const foreign = join(profilePath, 'plugins', 'other.js')
  await writeFile(foreign, '// another plugin')
  await register('uninstall', baseOpts)
  expect(await readdir(join(profilePath, 'plugins'))).toEqual(['other.js'])
  expect(await readFile(foreign, 'utf8')).toBe('// another plugin')
})

linux('rejects unsupported plugin versions, implicit models, links and unmanaged plugin paths', async () => {
  const opts = { ...options('1.19.6'), startupHook: true, contextModel: 'fixture/fixture' }
  for (const other of [
    { harnessVersion: '2.7.0' },
    { contextModel: undefined },
    { contextModel: '*/*' },
    { startupHook: false },
  ]) {
    await expect(register('plan', { ...opts, ...other })).rejects.toThrow()
  }
  await mkdir(profilePath)
  const plugins = join(profilePath, 'plugins')
  const { symlink } = await import('node:fs/promises')
  await symlink(root, plugins, 'dir')
  await expect(register('apply', opts)).rejects.toThrow(/directory/)
  expect(await readdir(root)).toEqual([])
  await rm(plugins)
  await mkdir(plugins)
  const file = join(plugins, 'memrova.js')
  await writeFile(file, '// foreign')
  await expect(register('apply', opts)).rejects.toThrow(/unmanaged/)
  expect(await readFile(file, 'utf8')).toBe('// foreign')
  expect(await readdir(profilePath)).toEqual(['plugins'])
})

linux(
  'manages the separate 2.6.7 server plugin while preserving foreign settings and plugin directories',
  async () => {
    const opts = { ...options(), startupHook: true, contextModel: 'fixture/fixture' }
    const dir = join(profilePath, 'plugins', 'memrova')
    const file = join(dir, 'index.js')
    const foreign = join(profilePath, 'plugins', 'foreign')
    await mkdir(foreign, { recursive: true })
    const settings = join(profilePath, 'opencode.jsonc')
    const original = '{\n  // Retain provider settings\n  "plugins":["./plugins/foreign"],\n}\n'
    await writeFile(settings, original)
    const plan = await register('plan', opts)
    expect(plan.changes[1]).toMatchObject({ feature: 'hook', path: file, status: 'add' })
    expect(await register('apply', opts)).toMatchObject({ changed: true })
    expect((await register('plan', options())).registered).toBe(true)
    const plugin = await readFile(file, 'utf8')
    expect(plugin).toContain("ctx.session.hook('context'")
    expect(plugin).not.toContain('experimental.chat.system.transform')
    expect(await register('apply', opts)).toMatchObject({ changed: false })
    await writeFile(file, plugin + '// user text')
    await expect(register('uninstall', options())).rejects.toThrow(/edited/)
    await writeFile(file, plugin)
    await register('uninstall', options())
    expect(await readFile(settings, 'utf8')).toBe(original)
    expect(await readdir(foreign)).toEqual([])
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'package.json'), '{}')
    await expect(register('apply', opts)).rejects.toThrow(/unmanaged/)
  },
)

it.runIf(process.platform !== 'linux')(
  'keeps the optional command disabled on unverified platforms',
  async () => {
    await expect(
      register('apply', { ...options('1.19.6'), startupHook: true, contextModel: 'fixture/fixture' }),
    ).rejects.toThrow(/Linux/)
    expect(await readdir(profilePath)).toEqual([])
  },
)
