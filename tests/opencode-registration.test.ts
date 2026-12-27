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
