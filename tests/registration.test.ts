import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { register } from '../packages/registration/index.js'

let base: string
let root: string
let profilePath: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'memrova-registration-test-'))
  root = join(base, 'workspace')
  profilePath = join(base, 'claude')
  await mkdir(root)
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

const options = () => ({
  source: 'claude-code' as const,
  root,
  profilePath,
  home: join(base, 'memory'),
  cli: join(base, "agent's CLI.js"),
})
const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'))

test('plans without writes and applies, repeats, and uninstalls only managed settings', async () => {
  const plan = await register('plan', options())
  const hookSupported = process.platform !== 'win32'
  expect(plan.changes.map((change) => change.status)).toEqual([
    'add',
    hookSupported ? 'add' : 'unsupported',
    'add',
  ])
  expect(await readdir(base)).toEqual(['workspace'])
  await mkdir(profilePath)
  const config = join(profilePath, '.claude.json')
  const settings = join(profilePath, 'settings.json')
  const foreignGroup = { matcher: 'startup', hooks: [{ type: 'command', command: 'existing' }] }
  await writeFile(
    config,
    JSON.stringify({ hints: { one: true }, projects: { [root]: { mcpServers: { foreign: {} } } } }),
  )
  await writeFile(settings, JSON.stringify({ hooks: { SessionStart: [foreignGroup] } }))
  const applied = await register('apply', options())
  expect(applied).toMatchObject({ changed: true, registered: true })
  if (!('backup' in applied) || !applied.backup) throw Error('Expected registration backup')
  const live = await json(config)
  expect(live.projects[root].mcpServers.memrova.args).toEqual([
    options().cli,
    'mcp',
    '--home',
    options().home,
  ])
  const groups = (await json(settings)).hooks.SessionStart
  if (hookSupported) expect(groups[1].hooks[0].command).toContain("agent'\"'\"'s CLI.js")
  else expect(groups).toEqual([foreignGroup])
  expect(await register('apply', options())).toMatchObject({ changed: false, registered: true })
  expect(await json(join(applied.backup, '.claude.json'))).toEqual({
    hints: { one: true },
    projects: { [root]: { mcpServers: { foreign: {} } } },
  })
  live.hints.two = true
  await writeFile(config, JSON.stringify(live))
  await register('uninstall', options())
  expect(await json(config)).toEqual({
    hints: { one: true, two: true },
    projects: { [root]: { mcpServers: { foreign: {} } } },
  })
  expect(await json(settings)).toEqual({ hooks: { SessionStart: [foreignGroup] } })
  await expect(readFile(join(profilePath, 'skills', 'memrova', 'SKILL.md'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(await register('uninstall', options())).toMatchObject({ changed: false, registered: false })
})

test('leaves conflicts and manually edited owned configuration untouched', async () => {
  await mkdir(profilePath)
  const config = join(profilePath, '.claude.json')
  const foreign = JSON.stringify({
    projects: { [root]: { mcpServers: { memrova: { command: 'foreign' } } } },
  })
  await writeFile(config, foreign)
  expect((await register('plan', options())).changes[0].status).toBe('conflict')
  await expect(register('apply', options())).rejects.toThrow('unmanaged Memrova server')
  expect(await readFile(config, 'utf8')).toBe(foreign)
  await rm(config)
  await register('apply', options())
  const settings = join(profilePath, 'settings.json')
  if (process.platform === 'win32') {
    await expect(readFile(settings)).rejects.toMatchObject({ code: 'ENOENT' })
    const changed = await json(config)
    changed.projects[root].mcpServers.memrova.command = 'manually changed'
    await writeFile(config, JSON.stringify(changed))
    await expect(register('uninstall', options())).rejects.toThrow('Owned MCP entry was edited')
    expect(await json(config)).toEqual(changed)
    return
  }
  const changed = await json(settings)
  changed.hooks.SessionStart[0].hooks[0].command = 'manually changed'
  await writeFile(settings, JSON.stringify(changed))
  await expect(register('uninstall', options())).rejects.toThrow('Owned hook was edited')
  expect(await json(settings)).toEqual(changed)
  expect((await json(config)).projects[root].mcpServers.memrova.command).toBe(process.execPath)
})

test('leaves disabled hooks alone and prevents a symlink from redirecting the skill', async () => {
  await mkdir(profilePath)
  const settings = join(profilePath, 'settings.json')
  const disabled = '{"disableAllHooks":true}\n'
  await writeFile(settings, disabled)
  expect((await register('plan', options())).changes[1].status).toBe('unsupported')
  await symlink(root, join(profilePath, 'skills'), 'dir')
  await expect(register('apply', options())).rejects.toThrow('Expected a real directory')
  expect(await readdir(root)).toEqual([])
  await rm(join(profilePath, 'skills'))
  await register('apply', options())
  await register('uninstall', options())
  expect(await readFile(settings, 'utf8')).toBe(disabled)
  await expect(readFile(join(profilePath, '.claude.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('rolls back earlier writes on a mid-plan failure and leaves other writers and pending work alone', async () => {
  const { commit: writeChanges } = await import('../packages/registration/files.js')
  const { cache } = await import('../apps/daemon/cache.js')
  const { enqueueMessage, queueStatus } = await import('../packages/sync/index.js')
  const db = cache(options().home)
  const stream = 'project:pending'
  try {
    enqueueMessage(db, stream, {
      id: 'a'.repeat(64),
      conversation_id: 'b'.repeat(64),
      source: 'generic',
      profile: 'work',
      native_id: 'c'.repeat(64),
      native_key: 'd'.repeat(64),
      seq: 1,
      role: 'user',
      kind: 'text',
      occurred_at: new Date().toISOString(),
      redacted_text: 'Unsent synthetic work',
      origin_type: 'log',
    })
    await mkdir(profilePath)
    const config = join(profilePath, '.claude.json'),
      settings = join(profilePath, 'settings.json')
    await writeFile(config, '{"foreign":1}')
    await writeFile(settings, '{"manual":true}')
    await expect(
      writeChanges(profilePath, [
        { path: config, before: '{"foreign":1}', after: '{"foreign":1,"temporary":2}' },
        { path: settings, before: '{}', after: '{"temporary":2}' },
      ]),
    ).rejects.toThrow('changed during registration')
    expect(await readFile(config, 'utf8')).toBe('{"foreign":1}')
    expect(await readFile(settings, 'utf8')).toBe('{"manual":true}')
    for (const action of ['apply', 'apply', 'uninstall', 'uninstall'] as const)
      await register(action, options())
    expect(await json(config)).toEqual({ foreign: 1 })
    expect(await json(settings)).toEqual({ manual: true })
    expect(queueStatus(db, stream).pending).toBe(1)
  } finally {
    db.close()
  }
})

test('manages only the Antigravity 1.6.4 stdio entry and respects user edits', async () => {
  const agy = { ...options(), source: 'antigravity' as const }
  await mkdir(profilePath)
  const path = join(profilePath, 'mcp_config.json')
  const existing = { mcpServers: { foreign: { command: 'existing' } }, preferences: { enable: false } }
  await writeFile(path, JSON.stringify(existing))
  const plan = await register('plan', agy)
  expect(plan.changes.map((c) => c.status)).toEqual(['add', 'unsupported', 'unsupported'])
  expect(await register('apply', agy)).toMatchObject({ changed: true, registered: true })
  const config = await json(path)
  expect(config.mcpServers.memrova).toEqual({
    command: process.execPath,
    args: [agy.cli, 'mcp', '--home', agy.home],
    disabled: false,
  })
  expect(await register('apply', agy)).toMatchObject({ changed: false })
  config.mcpServers.memrova.disabled = true
  await writeFile(path, JSON.stringify(config))
  await expect(register('uninstall', agy)).rejects.toThrow('edited')
  expect(await json(path)).toEqual(config)
  config.mcpServers.memrova.disabled = false
  await writeFile(path, JSON.stringify(config))
  expect(await register('uninstall', agy)).toMatchObject({ changed: true, registered: false })
  expect(await json(path)).toEqual(existing)
  expect(await register('uninstall', agy)).toMatchObject({ changed: false })
  expect(await readdir(profilePath)).not.toContain('skills')
})
