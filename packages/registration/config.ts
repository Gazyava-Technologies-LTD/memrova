import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { type Change } from './files.js'

export type Source = 'codex' | 'claude-code' | 'antigravity' | 'opencode' | 'gemini-cli'
export type OpenCodeVersion = '1.19.6' | '2.6.7'
export type OpenCodeConfigFile = 'opencode.json' | 'opencode.jsonc'
export type Feature = 'mcp' | 'hook' | 'skill'
export type Status = 'add' | 'present' | 'remove' | 'conflict' | 'missing' | 'unsupported'
export type State = {
  version: 1
  source: Source
  root: string
  home: string
  cli: string
  node: string
  created: Partial<Record<Feature, string[]>>
  harnessVersion?: OpenCodeVersion
  openCodeConfig?: OpenCodeConfigFile
}
export interface Entry {
  feature: Feature
  status: Status
  path: string
  target?: string
  detail?: string
  created?: string[]
  change?: Change
}

type Dictionary = Record<string, unknown>
const run = promisify(execFile)
const lineEnding = (value: string | undefined) => (value?.includes('\r\n') ? '\r\n' : '\n')
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex')

function object(input: unknown, path: string): Dictionary {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError(`Expected a JSON object at ${path}`)
  }
  return input as Dictionary
}

export function profileJson(text: string | undefined, path: string) {
  if (text === undefined) return {}
  try {
    return object(JSON.parse(text.replace(/^\uFEFF/, '')), path)
  } catch {
    throw new RangeError(`Invalid JSON configuration: ${path}`)
  }
}

function formatted(value: Dictionary, original: string | undefined) {
  const indent = original?.match(/\n([ \t]+)"/)?.[1] ?? '  '
  const ending = lineEnding(original)
  return (
    (original?.startsWith('\uFEFF') ? '\uFEFF' : '') +
    JSON.stringify(value, null, indent).replaceAll('\n', ending) +
    (original !== undefined && !original.endsWith('\n') ? '' : ending)
  )
}

export const shell = (arg: string) => "'" + arg.replaceAll("'", "'\"'\"'") + "'"
export const mcpArgs = (state: State) => [state.cli, 'mcp', '--home', state.home]
export const hookArgs = (state: State) => [
  state.cli,
  'hook',
  '--home',
  state.home,
  '--root',
  state.root,
  ...(state.source === 'gemini-cli' || state.source === 'opencode' ? ['--source', state.source] : []),
]

export async function inspectCodex(config: string | undefined) {
  const scratch = await mkdtemp(join(tmpdir(), 'memrova-codex-config-'))
  try {
    if (config !== undefined) await writeFile(join(scratch, 'config.toml'), config, { mode: 0o600 })
    const env = {
      PATH: process.env.PATH,
      HOME: scratch,
      USERPROFILE: scratch,
      CODEX_HOME: scratch,
      CLAUDE_CONFIG_DIR: join(scratch, 'claude'),
      XDG_CONFIG_HOME: join(scratch, 'config'),
      XDG_CACHE_HOME: join(scratch, 'cache'),
      XDG_DATA_HOME: join(scratch, 'data'),
      XDG_STATE_HOME: join(scratch, 'state'),
    }
    const { stdout } = await run('codex', ['mcp', 'list', '--json'], {
      cwd: scratch,
      env,
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
    })
    const servers: unknown = JSON.parse(stdout)
    if (!Array.isArray(servers)) throw new Error('Invalid server list')
    return servers
      .map((server) => object(server, 'Codex MCP list'))
      .find((server) => server.name === 'memrova')
  } catch {
    throw new RangeError('Codex CLI could not validate the selected TOML configuration')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function codexMcp(
  path: string,
  before: string | undefined,
  state: State,
  owned: boolean,
  removing: boolean,
): Promise<Entry> {
  const feature = 'mcp'
  const target = '[mcp_servers.memrova]'
  const entry = { feature, path, target } as const
  const ending = lineEnding(before)
  const ownBlock = [
    '# BEGIN MEMROVA REGISTRATION',
    target,
    `command = ${JSON.stringify(state.node)}`,
    `args = ${JSON.stringify(mcpArgs(state))}`,
    '# END MEMROVA REGISTRATION',
    '',
  ].join(ending)
  const active = (server: Dictionary | undefined) => {
    const transport = server?.transport as
      | Partial<{ type: string; args: string[]; command: string; cwd: string | null }>
      | undefined
    return (
      server?.enabled === true &&
      transport?.type === 'stdio' &&
      transport.command === state.node &&
      !transport.cwd &&
      isDeepStrictEqual(transport.args, mcpArgs(state))
    )
  }
  if (owned) {
    const index = before?.indexOf(ownBlock) ?? -1
    if (
      !before ||
      index < 0 ||
      (index > 0 && before[index - 1] !== '\n') ||
      before.indexOf(ownBlock, index + ownBlock.length) >= 0
    ) {
      return { ...entry, status: 'conflict', detail: 'Owned MCP block was edited or removed' }
    }
    if (!removing) return { ...entry, status: active(await inspectCodex(before)) ? 'present' : 'missing' }
    let prefix = before.slice(0, index)
    const suffix = before.slice(index + ownBlock.length)
    if (!suffix && state.created.mcp?.includes(`separator:${fingerprint(prefix)}`))
      prefix = prefix.slice(0, -ending.length)
    const after = prefix + suffix
    return {
      ...entry,
      status: 'remove',
      change: { path, before, after: !after && state.created.mcp?.includes('file') ? undefined : after },
    }
  }
  if (before?.includes('# BEGIN MEMROVA REGISTRATION') || (await inspectCodex(before))) {
    return { ...entry, status: 'conflict', detail: 'The profile already has an unmanaged Memrova server' }
  }
  if (removing) return { ...entry, status: 'missing' }
  const separator = before && !before.endsWith('\n') ? ending : ''
  const after = (before ?? '') + separator + ownBlock
  if (!active(await inspectCodex(after)))
    return { ...entry, status: 'conflict', detail: 'Codex did not load the proposed MCP server' }
  const created = [
    ...(before === undefined ? ['file'] : []),
    ...(separator ? [`separator:${fingerprint(before + separator)}`] : []),
  ]
  return { ...entry, status: 'add', created, change: { path, before, after } }
}

export function jsonMcp(
  path: string,
  before: string | undefined,
  state: State,
  owned: boolean,
  removing: boolean,
): Entry {
  const scoped = state.source === 'claude-code'
  const target = scoped ? `projects.${state.root}.mcpServers.memrova` : 'mcpServers.memrova'
  const entry = { feature: 'mcp', path, target } as const
  const config = profileJson(before, path)
  const introduced = before === undefined ? ['file'] : []
  function descend(parent: Dictionary, key: string, label: string) {
    if (!Object.hasOwn(parent, key)) {
      introduced.push(label)
      return (parent[key] = {})
    }
    return object(parent[key], label)
  }
  const projects = scoped ? descend(config, 'projects', 'projects') : config
  const project = scoped ? descend(projects, state.root, 'project') : config
  const servers = descend(project, 'mcpServers', 'mcpServers')
  const command = { command: state.node, args: mcpArgs(state) }
  const expected = scoped ? { type: 'stdio', ...command, env: {} } : { ...command, disabled: false }
  const current = servers.memrova
  if (owned) {
    if (!isDeepStrictEqual(current, expected))
      return { ...entry, status: 'conflict', detail: 'Owned MCP entry was edited or removed' }
    if (!removing) return { ...entry, status: 'present' }
    const created = state.created.mcp ?? []
    delete servers.memrova
    if (created.includes('mcpServers') && !Object.keys(servers).length) delete project.mcpServers
    if (scoped && created.includes('project') && !Object.keys(project).length) delete projects[state.root]
    if (scoped && created.includes('projects') && !Object.keys(projects).length) delete config.projects
    const after =
      created.includes('file') && !Object.keys(config).length ? undefined : formatted(config, before)
    return { ...entry, status: 'remove', change: { path, before, after } }
  }
  if (Object.hasOwn(servers, 'memrova'))
    return { ...entry, status: 'conflict', detail: 'The project already has an unmanaged Memrova server' }
  if (removing) return { ...entry, status: 'missing' }
  servers.memrova = expected
  return {
    ...entry,
    status: 'add',
    created: introduced,
    change: { path, before, after: formatted(config, before) },
  }
}

export function hook(
  path: string,
  before: string | undefined,
  state: State,
  owned: boolean,
  removing: boolean,
): Entry {
  const entry = { feature: 'hook', path, target: 'hooks.SessionStart' } as const
  if (process.platform === 'win32')
    return { ...entry, status: 'unsupported', detail: 'Hook shell has not been verified on Windows' }
  const config = profileJson(before, path)
  const hooks = Object.hasOwn(config, 'hooks') ? object(config.hooks, entry.target) : {}
  const hasSessionStart = Object.hasOwn(hooks, 'SessionStart')
  const groups = hasSessionStart ? hooks.SessionStart : []
  if (!Array.isArray(groups)) throw new RangeError(`Expected a hook matcher array: ${path}`)
  const expected = {
    matcher: 'startup|resume',
    hooks: [{ type: 'command', command: [state.node, ...hookArgs(state)].map(shell).join(' '), timeout: 5 }],
  }
  const matches = groups.filter((group) => isDeepStrictEqual(group, expected))
  const disabled = config.disableAllHooks === true
  if (owned) {
    if (matches.length !== 1)
      return { ...entry, status: 'conflict', detail: 'Owned hook was edited, duplicated or removed' }
    if (!removing)
      return disabled
        ? { ...entry, status: 'unsupported', detail: 'This profile disables hooks' }
        : { ...entry, status: 'present' }
    const created = state.created.hook ?? []
    hooks.SessionStart = groups.filter((group) => !isDeepStrictEqual(group, expected))
    if (created.includes('SessionStart') && !(hooks.SessionStart as unknown[]).length)
      delete hooks.SessionStart
    if (created.includes('hooks') && !Object.keys(hooks).length) delete config.hooks
    const after =
      created.includes('file') && !Object.keys(config).length ? undefined : formatted(config, before)
    return { ...entry, status: 'remove', change: { path, before, after } }
  }
  if (matches.length)
    return { ...entry, status: 'conflict', detail: 'The profile already has an unmanaged matching hook' }
  if (removing) return { ...entry, status: 'missing' }
  if (disabled) return { ...entry, status: 'unsupported', detail: 'This profile disables hooks' }
  const created = [
    ...(before === undefined ? ['file'] : []),
    ...(!Object.hasOwn(config, 'hooks') ? ['hooks'] : []),
    ...(!hasSessionStart ? ['SessionStart'] : []),
  ]
  config.hooks = hooks
  hooks.SessionStart = [...groups, expected]
  return { ...entry, status: 'add', created, change: { path, before, after: formatted(config, before) } }
}
