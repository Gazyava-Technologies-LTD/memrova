import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  jsonMcp,
  codexMcp,
  hook,
  hookArgs,
  mcpArgs,
  profileJson,
  type Entry,
  type Feature,
  type Source,
  type State,
} from './config.js'
import { commit, missing, read, subdirectories } from './files.js'

type Action = 'plan' | 'apply' | 'verify' | 'uninstall'
type Options = { source: Source; profilePath: string; root: string; home: string; cli: string }
const skillHash = (text: string) => createHash('sha256').update(text).digest('hex')

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if (!missing(error)) throw error
    const parent = dirname(path)
    if (parent === path) throw error
    return join(await canonical(parent), basename(path))
  }
}

function pathOption(input: string) {
  if (!input || /[\u0000-\u001f\u007f]/u.test(input))
    throw new RangeError('Provide a filesystem path without control characters')
  return resolve(input)
}

function registrationState(content: string, pathname: string): State {
  const parsed = profileJson(content, pathname) as Partial<State>
  if (
    parsed.version !== 1 ||
    !parsed.created ||
    typeof parsed.created !== 'object' ||
    Array.isArray(parsed.created) ||
    !Object.values(parsed.created).every(
      (value) => Array.isArray(value) && value.every((item) => typeof item === 'string'),
    ) ||
    [parsed.root, parsed.cli, parsed.node, parsed.home].some((value) => typeof value !== 'string')
  ) {
    throw new RangeError(`Unrecognized registration state: ${pathname}`)
  }
  return parsed as State
}

async function readProfileFile(profile: string, pathname: string) {
  await subdirectories(profile, pathname)
  return read(pathname)
}

async function skill(
  pathname: string,
  current: string | undefined,
  state: State,
  removing: boolean,
): Promise<Entry> {
  const entry = { feature: 'skill', path: pathname, target: 'memrova' } as const
  if (state.created.skill) {
    if (current === undefined || !state.created.skill.includes(skillHash(current))) {
      return { ...entry, status: 'conflict', detail: 'Owned skill was edited or removed' }
    }
    return removing
      ? { ...entry, status: 'remove', change: { path: pathname, before: current } }
      : { ...entry, status: 'present' }
  }
  if (current !== undefined)
    return { ...entry, status: 'conflict', detail: 'The profile already has an unmanaged Memrova skill' }
  if (removing) return { ...entry, status: 'missing' }
  const name = 'skills/memrova/SKILL.md'
  const content =
    (await read(fileURLToPath(new URL(`../../${name}`, import.meta.url)))) ??
    (await read(fileURLToPath(new URL(`../../../${name}`, import.meta.url))))
  if (content === undefined) throw new RangeError('Bundled Memrova skill is missing')
  return {
    ...entry,
    status: 'add',
    created: [skillHash(content)],
    change: { path: pathname, after: content },
  }
}

async function mcpProbe(state: State) {
  const transport = new StdioClientTransport({
    command: state.node,
    args: mcpArgs(state),
    cwd: state.root,
    stderr: 'ignore',
  })
  const client = new Client({ name: 'memrova-registration', version: '1' })
  try {
    await client.connect(transport, { timeout: 3000 })
    const { tools } = await client.listTools(undefined, { timeout: 3000 })
    return tools.some((tool) => tool.name === 'context_get') ? 'ready' : 'missing-tool'
  } catch {
    return 'failed'
  } finally {
    await client.close().catch(() => undefined)
  }
}

async function hookProbe(state: State, otherDirectory: string) {
  return new Promise<'ready' | 'failed'>((result) => {
    const child = execFile(
      state.node,
      hookArgs(state),
      { cwd: state.root, timeout: 3000 },
      (error, stdout) => {
        result(!error && stdout.trim() === '{}' ? 'ready' : 'failed')
      },
    )
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(
      JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: otherDirectory }),
    )
  })
}

export async function register(action: Action, opts: Options) {
  if (!['plan', 'apply', 'verify', 'uninstall'].includes(action))
    throw new RangeError('Unknown registration action')
  const source = opts.source
  if (source !== 'codex' && source !== 'claude-code' && source !== 'antigravity')
    throw new RangeError('Use codex, claude-code or antigravity as source')
  const requestedProfile = pathOption(opts.profilePath)
  const profile = await canonical(requestedProfile)
  const root = await realpath(pathOption(opts.root))
  if (!(await lstat(root)).isDirectory()) throw new RangeError('Project root must be a directory')
  const home = pathOption(opts.home)
  const cli = pathOption(opts.cli)
  const node = pathOption(process.execPath)
  const marker = join(profile, '.memrova-registration.json')
  const mutating = action === 'apply' || action === 'uninstall'
  const lock = join(profile, '.memrova-registration.lock')
  let locked = false
  if (mutating) {
    if (action === 'apply') await mkdir(profile, { recursive: true, mode: 0o700 })
    try {
      await mkdir(lock, { mode: 0o700 })
      locked = true
    } catch (error) {
      if (!missing(error)) throw new RangeError('Could not lock the selected profile for registration')
      if (action !== 'uninstall') throw error
    }
  }
  try {
    const original = await read(marker)
    const state =
      original === undefined
        ? ({ version: 1, source, root, home, cli, node, created: {} } satisfies State)
        : registrationState(original, marker)
    if (state.source !== source || state.root !== root) {
      throw new RangeError('This profile has a Memrova registration for another source or project')
    }
    if (action !== 'uninstall' && (state.home !== home || state.cli !== cli || state.node !== node)) {
      throw new RangeError(
        'This profile uses a different Memrova installation. Uninstall it before changing its paths.',
      )
    }
    const mcpOnly = source === 'antigravity'
    const mcpPath = join(
      profile,
      { codex: 'config.toml', 'claude-code': '.claude.json', antigravity: 'mcp_config.json' }[source],
    )
    const hookPath = join(profile, source === 'codex' ? 'hooks.json' : 'settings.json')
    const skillPath = join(profile, 'skills', 'memrova', 'SKILL.md')
    const removing = action === 'uninstall'
    const [mcpCurrent, hookCurrent, skillCurrent] = await Promise.all([
      read(mcpPath),
      mcpOnly ? undefined : read(hookPath),
      mcpOnly ? undefined : readProfileFile(profile, skillPath),
    ])
    const mcpConfig = source === 'codex' ? codexMcp : jsonMcp
    const entries: Entry[] = [
      await mcpConfig(mcpPath, mcpCurrent, state, !!state.created.mcp, removing),
      mcpOnly
        ? { feature: 'hook', path: profile, status: 'unsupported' }
        : hook(hookPath, hookCurrent, state, !!state.created.hook, removing),
      mcpOnly
        ? { feature: 'skill', path: profile, status: 'unsupported' }
        : await skill(skillPath, skillCurrent, state, removing),
    ]
    const changes = entries.map(({ feature, status, path, target, detail }) => ({
      feature,
      status,
      path,
      target,
      detail,
    }))
    const summary = {
      action,
      source,
      profile,
      root,
      changes,
      registered:
        original !== undefined &&
        entries.every((entry) => entry.status === 'present' || entry.status === 'unsupported'),
    }
    if (action === 'plan') return summary
    if (action === 'verify') {
      const mcp = summary.registered ? await mcpProbe(state) : 'not-run'
      // A guaranteed distinct directory gives this probe no access to daemon context.
      const candidate = [profile, dirname(root)].find((pathname) => pathname !== root)
      const hookStatus = entries.find((entry) => entry.feature === 'hook')?.status
      const hookCheck =
        summary.registered && candidate && hookStatus === 'present'
          ? await hookProbe(state, candidate)
          : 'not-run'
      return {
        ...summary,
        probes: { mcp, hookIsolation: hookCheck },
        verified: mcp === 'ready' && (hookStatus !== 'present' || hookCheck === 'ready'),
      }
    }
    const conflict = entries.find((entry) => entry.status === 'conflict')
    if (conflict) throw new RangeError(`${conflict.detail}: ${conflict.path}`)
    const mutations = entries.flatMap((entry) => (entry.change ? [entry.change] : []))
    if (action === 'apply') {
      const added = entries.filter(
        (entry): entry is Entry & { feature: Feature; created: string[] } =>
          entry.status === 'add' && entry.created !== undefined,
      )
      for (const entry of added) state.created[entry.feature] = entry.created
      if (added.length)
        mutations.push({ path: marker, before: original, after: JSON.stringify(state, null, 2) + '\n' })
    } else if (original !== undefined) {
      mutations.push({ path: marker, before: original })
    }
    const backup = await commit(profile, mutations)
    const installed =
      action === 'apply' && entries.every((entry) => ['add', 'present', 'unsupported'].includes(entry.status))
    return { ...summary, changed: mutations.length > 0, registered: installed, backup }
  } finally {
    if (locked) await rm(lock, { recursive: true })
  }
}
