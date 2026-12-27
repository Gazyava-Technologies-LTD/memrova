import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'jsonc-parser'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { register } from '../packages/registration/index.js'

let base: string
let profilePath: string
let root: string
let file: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'memrova-gemini-registration-'))
  root = join(base, 'project')
  profilePath = join(base, '.gemini')
  file = join(profilePath, 'settings.json')
  await mkdir(root)
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

const options = () => ({
  source: 'gemini-cli' as const,
  root,
  profilePath,
  home: join(base, 'memory home'),
  cli: join(base, "agent's CLI.js"),
})

it('plans without writes and applies and uninstalls only its own stdio entry', async () => {
  const opts = options()
  const plan = await register('plan', opts)
  expect(plan.changes.map(({ status }) => status)).toEqual(['add', 'unsupported', 'unsupported'])
  expect(await readdir(base)).toEqual(['project'])
  await mkdir(profilePath)
  const before =
    '{\r\n  "mcpServers": {\r\n    // Foreign server.\r\n    "other": {"command":"other"}\r\n  }\r\n}\r\n'
  await writeFile(file, before)
  const result = await register('apply', opts)
  expect(result).toMatchObject({ changed: true, registered: true })
  if (!('backup' in result) || !result.backup) throw Error('Expected registration backup')
  expect(await readFile(join(result.backup, 'settings.json'), 'utf8')).toBe(before)
  const installed = await readFile(file, 'utf8')
  expect(parse(installed).mcpServers).toEqual({
    memrova: { command: process.execPath, args: [opts.cli, 'mcp', '--home', opts.home] },
    other: { command: 'other' },
  })
  expect(await register('apply', opts)).toMatchObject({ changed: false, registered: true })
  const edit = (value: string) => value.replace('// Foreign server.', '// Edited by the operator.')
  await writeFile(file, edit(installed))
  expect(await register('uninstall', opts)).toMatchObject({ changed: true, registered: false })
  expect(await readFile(file, 'utf8')).toBe(edit(before))
  expect(await register('uninstall', opts)).toMatchObject({ changed: false })
  expect(await readdir(profilePath)).not.toContain('skills')
})

it('respects policy and unmanaged entries, with no writes to the selected settings', async () => {
  const opts = options()
  await mkdir(profilePath)
  for (const [before, error] of [
    ['{"mcp":{"allowed":["other"]}}', 'blocks the Memrova server'],
    ['{"mcp":{"excluded":["memrova"]}}', 'blocks the Memrova server'],
    ['{"mcpServers":{"memrova":{"command":"other"}}}', 'unmanaged Memrova server'],
    ['{"mcpServers":{"memrova":{},"memrova":{}}}', 'Duplicate Gemini CLI MCP key memrova'],
    ['{"mcpServers":{},}', 'Invalid Gemini CLI JSON configuration'],
    ['\uFEFF{"mcpServers":{}}', 'UTF-8 without a BOM'],
  ] as const) {
    await writeFile(file, before)
    await expect(register('apply', opts)).rejects.toThrow(error)
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(await readdir(profilePath)).toEqual(['settings.json'])
  }
  await expect(register('apply', { ...opts, cli: join(base, '$FIXTURE') })).rejects.toThrow(
    'configuration substitutions',
  )
})

it('refuses an edited owned command and leaves policies intact during uninstall', async () => {
  const opts = options()
  await register('apply', opts)
  const installed = await readFile(file, 'utf8')
  const edited = installed.replace('"command":', '"trust": true, "command":')
  await writeFile(file, edited)
  await expect(register('uninstall', opts)).rejects.toThrow('Owned MCP entry was edited')
  expect(await readFile(file, 'utf8')).toBe(edited)
  await writeFile(file, installed.replace('{', '{\n  "mcp":{"excluded":["memrova"]},'))
  expect(await register('verify', opts)).toMatchObject({ registered: false, verified: false })
  expect(await register('uninstall', opts)).toMatchObject({ changed: true })
  expect(parse(await readFile(file, 'utf8'))).toEqual({ mcp: { excluded: ['memrova'] } })
})
