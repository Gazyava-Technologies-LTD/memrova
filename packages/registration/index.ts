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
import { geminiSettings, geminiSubstitution } from './gemini.js'
import { openCodeContext, validContextModel } from './opencode-context.js'
import { isOpenCodeVersion, openCodeMcp } from './opencode.js'

type Action = 'plan' | 'apply' | 'verify' | 'uninstall'
type Options = {
  source: Source
  profilePath: string
  root: string
  home: string
  cli: string
  harnessVersion?: string
  startupHook?: boolean
  contextModel?: string
}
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
    [parsed.root, parsed.cli, parsed.node, parsed.home].some((value) => typeof value !== 'string') ||
    (parsed.source === 'opencode' &&
      (!isOpenCodeVersion(parsed.harnessVersion) ||
        (parsed.openCodeConfig !== 'opencode.json' && parsed.openCodeConfig !== 'opencode.jsonc')))
  ) {
    throw new RangeError(`Unrecognized registration state: ${pathname}`)
  }
  return parsed as State
}

async function readProfileFile(profile: string, pathname: string) {
  await subdirectories(profile, pathname)
  return read(pathname)
}

async function mcpEntry(profile: string, state: State, removing: boolean): Promise<Entry> {
  const { source } = state
  if (source === 'opencode') return openCodeMcp(profile, state, removing)
  if (source === 'gemini-cli') throw new RangeError('Gemini CLI settings require a combined plan')
  const owned = state.created.mcp !== undefined
  const pathname = join(
    profile,
    { codex: 'config.toml', 'claude-code': '.claude.json', antigravity: 'mcp_config.json' }[source],
  )
  return (source === 'codex' ? codexMcp : jsonMcp)(pathname, await read(pathname), state, owned, removing)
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
      {
        cwd: otherDirectory,
        timeout: 3000,
        env:
          state.source === 'gemini-cli'
            ? { ...process.env, GEMINI_PROJECT_DIR: otherDirectory, GEMINI_SESSION_ID: 'probe' }
            : process.env,
      },
      (error, stdout) => {
        result(!error && stdout.trim() === '{}' ? 'ready' : 'failed')
      },
    )
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(
      JSON.stringify({
        hook_event_name: state.source === 'opencode' ? 'OpenCodeRequest' : 'SessionStart',
        session_id: 'probe',
        source: 'startup',
        cwd: otherDirectory,
      }),
    )
  })
}

export async function register(action: Action, opts: Options) {
  if (!['plan', 'apply', 'verify', 'uninstall'].includes(action))
    throw new RangeError('Unknown registration action')
  const { source, harnessVersion } = opts
  if (!['codex', 'claude-code', 'antigravity', 'opencode', 'gemini-cli'].includes(source))
    throw new RangeError('Use codex, claude-code, antigravity, opencode or gemini-cli as source')
  if (source === 'opencode' && !isOpenCodeVersion(harnessVersion))
    throw new RangeError('Provide --harness-version 2.6.7 or 1.19.6 for OpenCode')
  if (opts.startupHook && source !== 'gemini-cli' && source !== 'opencode')
    throw new RangeError('--startup-hook requires Gemini CLI or OpenCode')
  if ((source === 'opencode' && opts.startupHook) || opts.contextModel !== undefined) {
    if (source !== 'opencode' || !opts.startupHook || !validContextModel(opts.contextModel))
      throw new RangeError('OpenCode requires --startup-hook --context-model PROVIDER/MODEL')
  }
  if (
    source === 'gemini-cli' &&
    (opts.startupHook || harnessVersion !== undefined) &&
    harnessVersion !== '0.74.1'
  )
    throw new RangeError('Gemini CLI startup requires --harness-version 0.74.1')
  if (source !== 'opencode' && source !== 'gemini-cli' && harnessVersion !== undefined)
    throw new RangeError('--harness-version applies to OpenCode or Gemini CLI registration')
  const requestedProfile = pathOption(opts.profilePath)
  const profile = await canonical(requestedProfile)
  const root = await realpath(pathOption(opts.root))
  if (!(await lstat(root)).isDirectory()) throw new RangeError('Project root must be a directory')
  const home = pathOption(opts.home)
  const cli = pathOption(opts.cli)
  const node = pathOption(process.execPath)
  if (source === 'opencode' && [home, cli, node].some((pathname) => /\{(?:env|file):/i.test(pathname)))
    throw new RangeError('OpenCode command paths cannot contain configuration substitutions')
  if (source === 'gemini-cli' && [home, cli, node, root].some(geminiSubstitution))
    throw new RangeError('Gemini CLI command paths cannot contain configuration substitutions')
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
        ? ({
            version: 1,
            source,
            root,
            home,
            cli,
            node,
            created: {},
            harnessVersion: isOpenCodeVersion(harnessVersion) ? harnessVersion : undefined,
          } satisfies State)
        : registrationState(original, marker)
    if (state.source !== source || state.root !== root) {
      throw new RangeError('This profile has a Memrova registration for another source or project')
    }
    if (source === 'opencode' && state.harnessVersion !== harnessVersion)
      throw new RangeError(
        'The selected profile uses a different OpenCode version. Uninstall its recorded version first.',
      )
    if (action !== 'uninstall' && (state.home !== home || state.cli !== cli || state.node !== node)) {
      throw new RangeError(
        'This profile uses a different Memrova installation. Uninstall it before changing its paths.',
      )
    }
    const removing = action === 'uninstall'
    const entries: Entry[] = []
    if (source === 'gemini-cli') {
      entries.push(...(await geminiSettings(profile, state, removing, !!opts.startupHook)))
    } else {
      entries.push(await mcpEntry(profile, state, removing))
      if (source === 'opencode')
        entries.push(await openCodeContext(profile, state, opts.contextModel, removing))
      else if (source === 'antigravity')
        entries.push({ feature: 'hook', path: profile, status: 'unsupported' })
      else {
        const hookPath = join(profile, source === 'codex' ? 'hooks.json' : 'settings.json')
        entries.push(hook(hookPath, await read(hookPath), state, !!state.created.hook, removing))
      }
    }
    if (source === 'claude-code' || source === 'codex') {
      const skillPath = join(profile, 'skills', 'memrova', 'SKILL.md')
      entries.push(await skill(skillPath, await readProfileFile(profile, skillPath), state, removing))
    } else entries.push({ feature: 'skill', path: profile, status: 'unsupported' })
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
