import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, link, lstat, mkdtemp, open, realpath, rename, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { readSources } from './sources.js'
import { openCodeVersion } from '../../packages/adapters/opencode-live.js'
import { slug } from '../../packages/adapters/schema.js'
import { validProject } from '../../packages/database/index.js'
import { missing } from '../../packages/registration/files.js'

export type AutostartAction = 'plan' | 'apply' | 'verify' | 'uninstall'

export interface AutostartOptions {
  unitPath: string
  root: string
  project: string
  home: string
  cli: string
  node?: string
  local?: boolean
  branch?: string
  source?: 'codex' | 'claude-code' | 'opencode' | 'gemini-cli'
  harnessVersion?: string
  sources?: string
  sourcesDigest?: string
  profilePath?: string
  profile?: string
  paused?: boolean
  private?: boolean
  autoCheckpoint?: boolean
}

const controls = /[\p{Cc}\u2028\u2029]/u
const systemDirectories = [
  '/etc/systemd',
  '/run/systemd',
  '/usr/lib/systemd',
  '/usr/local/lib/systemd',
  '/lib/systemd',
  '/usr/share/systemd',
  '/usr/local/share/systemd',
]

function absolute(path: string, label: string) {
  if (typeof path !== 'string' || !isAbsolute(path) || controls.test(path))
    throw new RangeError(`Provide an absolute ${label} path`)
  return resolve(path)
}

function argument(value: string) {
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%') + '"'
}

function render(options: AutostartOptions, unitPath: string, removing: boolean) {
  const { project, branch, profile, source } = options
  if (typeof project !== 'string' || !validProject.test(project)) throw new RangeError('Provide a project ID')
  if (branch !== undefined && (!branch || controls.test(branch))) throw new RangeError('Invalid branch')
  if (source !== undefined || profile !== undefined || options.profilePath !== undefined) {
    if (
      (source !== 'codex' && source !== 'claude-code' && source !== 'opencode' && source !== 'gemini-cli') ||
      !slug.safeParse(profile).success ||
      !options.profilePath
    )
      throw new RangeError('Select a supported source, profile name and profile directory to watch')
  }
  if (source === 'gemini-cli') {
    if (options.harnessVersion !== '0.74.1')
      throw new RangeError('Gemini CLI requires --harness-version 0.74.1')
  } else if (
    source === 'opencode' ? !openCodeVersion(options.harnessVersion) : options.harnessVersion !== undefined
  )
    throw new RangeError('OpenCode requires --harness-version 1.19.6 or 2.6.7')
  if (options.autoCheckpoint && source !== 'codex' && source !== 'claude-code')
    throw new RangeError('Automatic checkpoints require a Claude Code or Codex profile')

  const root = absolute(options.root, 'project root')
  const home = absolute(options.home, 'Memrova home')
  const cli = absolute(options.cli, 'Memrova CLI')
  const node = absolute(options.node ?? process.execPath, 'Node executable')
  if (/["'\\]/.test(node))
    throw new RangeError('Systemd executable paths cannot contain quotes or backslashes')
  const profilePath =
    options.profilePath === undefined ? undefined : absolute(options.profilePath, 'profile directory')
  const args = [node, cli, 'daemon', '--root', root, '--project', project, '--home', home]
  if (options.sources !== undefined) {
    if (
      source !== undefined ||
      profile !== undefined ||
      profilePath !== undefined ||
      options.autoCheckpoint ||
      options.harnessVersion !== undefined
    )
      throw new RangeError('Choose a single profile or --sources')
    const manifest = absolute(options.sources, 'sources file')
    const digest =
      removing && options.sourcesDigest !== undefined
        ? options.sourcesDigest
        : readSources(manifest, options.sourcesDigest).digest
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new RangeError('Invalid sources SHA-256')
    args.push('--sources', manifest, '--sources-sha256', digest)
  } else if (options.sourcesDigest !== undefined) throw new RangeError('Provide --sources with its SHA-256')
  if (branch !== undefined) args.push(`--branch=${branch}`)
  if (source && profile && profilePath)
    args.push('--source', source, `--profile=${profile}`, '--path', profilePath)
  if (options.harnessVersion) args.push('--harness-version', options.harnessVersion)
  if (options.local) args.push('--local')
  if (options.paused) args.push('--paused')
  if (options.private) args.push('--private')
  if (options.autoCheckpoint) args.push('--auto-checkpoint')
  // The colon disables systemd environment-variable substitution. Percent specifiers use %%.
  const body = [
    '[Unit]',
    `Description=Memrova daemon for ${project}`,
    '',
    '[Service]',
    'Type=exec',
    `ExecStart=:${args.map(argument).join(' ')}`,
    'Restart=on-failure',
    'RestartSec=5s',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
  const fingerprint = createHash('sha256').update(unitPath).update('\0').update(body).digest('hex')
  const content = `# Managed by Memrova (systemd user unit v1, ${fingerprint})\n${body}`
  if (Buffer.byteLength(content) > 16 * 1024) throw new RangeError('Unit content is too large')
  return { content, root, home, cli, node, profilePath, source }
}

async function checkLaunchPaths({ root, home, cli, node, profilePath, source }: ReturnType<typeof render>) {
  if (!(await stat(root)).isDirectory() || (await realpath(root)) !== root)
    throw new RangeError('Provide a canonical project directory')
  const homeInfo = await lstat(home).catch((error: unknown) => {
    if (!missing(error)) throw error
  })
  if (
    homeInfo &&
    (!homeInfo.isDirectory() || homeInfo.uid !== process.getuid!() || (homeInfo.mode & 0o077) !== 0)
  )
    throw new RangeError('Provide a private Memrova home directory')
  if (profilePath && source === 'opencode') {
    if (!(await lstat(profilePath)).isFile() || (await realpath(profilePath)) !== profilePath)
      throw new RangeError('Choose the original OpenCode database')
  } else if (profilePath && source === 'gemini-cli' && (await realpath(profilePath)) !== profilePath)
    throw new RangeError('Choose a canonical Gemini CLI profile directory')
  else if (profilePath && !(await stat(profilePath)).isDirectory())
    throw new RangeError('Expected a profile directory')
  if (!(await stat(node)).isFile() || !(await stat(cli)).isFile())
    throw new RangeError('Expected Node and CLI files')
  await access(node, constants.X_OK)
  await access(cli, constants.R_OK)
}

type UnitStatus = 'missing' | 'unchanged' | 'conflict'

export interface AutostartResult {
  action: AutostartAction
  backend: 'systemd-user'
  unitPath: string
  status: UnitStatus | 'add'
  registered: boolean
  content?: string
  verified?: boolean
  changed?: boolean
}

async function inspect(path: string, expected: Buffer): Promise<UnitStatus> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    (error: NodeJS.ErrnoException) => {
      if (missing(error)) return 'missing' as const
      if (['ELOOP', 'ENXIO', 'EACCES', 'EPERM'].includes(error.code ?? '')) return 'conflict' as const
      throw error
    },
  )
  if (typeof file === 'string') return file
  try {
    const info = await file.stat()
    if (
      !info.isFile() ||
      info.uid !== process.getuid!() ||
      (info.mode & 0o7777) !== 0o600 ||
      info.size !== expected.length
    )
      return 'conflict'
    const data = Buffer.alloc(expected.length + 1)
    const { bytesRead } = await file.read(data)
    return bytesRead === expected.length && data.subarray(0, bytesRead).equals(expected)
      ? 'unchanged'
      : 'conflict'
  } finally {
    await file.close()
  }
}

const conflict = () =>
  new RangeError('The selected unit is unmanaged or has changed; review it before proceeding')

async function apply(path: string, expected: Buffer) {
  const staging = await mkdtemp(join(dirname(path), '.memrova-autostart-'))
  const staged = join(staging, 'unit')
  try {
    const file = await open(staged, 'wx', 0o600)
    try {
      await file.chmod(0o600)
      await file.writeFile(expected)
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      await link(staged, path)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if ((await inspect(path, expected)) === 'unchanged') return false
      throw conflict()
    }
  } finally {
    await unlink(staged).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
    await rmdir(staging)
  }
}

async function uninstall(path: string, expected: Buffer) {
  const staging = await mkdtemp(join(dirname(path), '.memrova-autostart-'))
  const moved = join(staging, basename(path))
  let retained = false
  try {
    try {
      await rename(path, moved)
    } catch (error) {
      if (missing(error)) return false
      throw error
    }
    // Recheck the file moved into staging so a concurrent replacement cannot be deleted.
    retained = true
    if ((await inspect(moved, expected).catch(() => 'conflict')) !== 'unchanged') {
      try {
        await link(moved, path)
      } catch {
        throw new RangeError(`The unit changed during removal. The moved file was kept at ${moved}`)
      }
      await unlink(moved)
      retained = false
      throw conflict()
    }
    await unlink(moved)
    retained = false
    return true
  } finally {
    if (!retained) await rmdir(staging)
  }
}

export async function autostart(
  action: AutostartAction,
  options: AutostartOptions,
): Promise<AutostartResult> {
  if (process.platform !== 'linux') throw new RangeError('Systemd user units require Linux')
  if (!['plan', 'apply', 'verify', 'uninstall'].includes(action))
    throw new RangeError('Unknown autostart action')
  const unitPath = absolute(options.unitPath, 'systemd unit')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,246}\.service$/.test(basename(unitPath)))
    throw new RangeError('Provide a .service file name')
  const parent = dirname(unitPath)
  const info = await lstat(parent)
  if (
    parent === '/' ||
    !info.isDirectory() ||
    info.uid !== process.getuid!() ||
    (info.mode & 0o022) !== 0 ||
    (await realpath(parent)) !== parent ||
    systemDirectories.some((path) => parent === path || parent.startsWith(path + '/'))
  )
    throw new RangeError('Select a real user-owned unit directory outside the system directories')

  const plan = render(options, unitPath, action === 'uninstall')
  if (action !== 'uninstall') await checkLaunchPaths(plan)
  const expected = Buffer.from(plan.content)
  const status = await inspect(unitPath, expected)
  const summary = {
    action,
    backend: 'systemd-user' as const,
    unitPath,
    status,
    registered: status === 'unchanged',
  }
  if (action === 'plan')
    return { ...summary, status: status === 'missing' ? 'add' : status, content: plan.content }
  if (action === 'verify') return { ...summary, verified: summary.registered }
  if (status === 'conflict') throw conflict()
  if (action === 'apply')
    return {
      ...summary,
      status: 'unchanged',
      changed: status === 'missing' && (await apply(unitPath, expected)),
      registered: true,
    }
  return {
    ...summary,
    status: 'missing',
    changed: status === 'unchanged' && (await uninstall(unitPath, expected)),
    registered: false,
  }
}
