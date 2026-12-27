import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { getNodeValue, parseTree, type Node, type ParseError } from 'jsonc-parser'
import { z } from 'zod'
import { openCodeVersion } from '../../packages/adapters/opencode-live.js'
import { slug } from '../../packages/adapters/schema.js'
import type { ImportArgs } from './cache.js'

export type DaemonArgs = ImportArgs & {
  branch?: string
  'auto-checkpoint'?: boolean
  'harness-version'?: string
  sources?: string
  'sources-sha256'?: string
}
const base = {
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((p) => isAbsolute(p) && resolve(p) === p && !/[\p{Cc}\u2028\u2029]/u.test(p)),
  profile: slug,
}
const source = z.discriminatedUnion('source', [
  z.strictObject({ ...base, source: z.literal('codex'), auto_checkpoint: z.boolean().optional() }),
  z.strictObject({ ...base, source: z.literal('claude-code'), auto_checkpoint: z.boolean().optional() }),
  z.strictObject({ ...base, source: z.literal('gemini-cli'), harness_version: z.literal('0.74.1') }),
  z.strictObject({ ...base, source: z.literal('opencode'), harness_version: z.enum(['1.19.6', '2.6.7']) }),
])
const manifest = z.strictObject({ version: z.literal(1), sources: z.array(source).min(1).max(32) })
const invalid = () =>
  new RangeError('Choose a valid version 1 sources file with distinct profiles and canonical paths')
function unique(node: Node, depth = 0) {
  if (depth > 8) throw invalid()
  if (node.type === 'object') {
    const keys = new Set<string>()
    for (const field of node.children ?? []) {
      const [key, value] = field.children ?? []
      if (!key || !value || keys.has(key.value)) throw invalid()
      keys.add(key.value)
      unique(value, depth + 1)
    }
  } else if (node.type === 'array') for (const item of node.children ?? []) unique(item, depth + 1)
}

function validatePath(entry: z.infer<typeof source>) {
  let location = entry.path
  let info = lstatSync(location, { throwIfNoEntry: false })
  if (info && (entry.source === 'opencode' ? !info.isFile() : !info.isDirectory())) throw invalid()
  // The profile may not have been created yet. Check its existing ancestors.
  while (!info) {
    if (dirname(location) === location) throw invalid()
    location = dirname(location)
    info = lstatSync(location, { throwIfNoEntry: false })
  }
  if (realpathSync(location) !== location) throw invalid()
}

export function readSources(file: string, pin?: string) {
  const name = resolve(file)
  let data: Buffer
  try {
    if (!file || realpathSync(name) !== name) throw invalid()
    const fd = openSync(name, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = fstatSync(fd, { bigint: true })
      if (
        !info.isFile() ||
        info.size > 65536n ||
        info.nlink !== 1n ||
        (process.getuid && (info.uid !== BigInt(process.getuid()) || (info.mode & 0o022n) !== 0n))
      )
        throw invalid()
      data = Buffer.alloc(Number(info.size))
      if (readSync(fd, data) !== data.length) throw invalid()
      const current = lstatSync(name, { bigint: true })
      if (
        current.ino !== info.ino ||
        current.dev !== info.dev ||
        current.ctimeNs !== info.ctimeNs ||
        current.size !== info.size
      )
        throw invalid()
    } finally {
      closeSync(fd)
    }
  } catch {
    throw new RangeError('Provide an unchanged, owner-controlled sources file up to 64 KiB without links')
  }
  const digest = createHash('sha256').update(data).digest('hex')
  if (pin !== undefined && pin !== digest)
    throw new RangeError('Sources file changed. Review the selection before restarting.')
  try {
    const errors: ParseError[] = []
    const tree = parseTree(new TextDecoder('utf-8', { fatal: true }).decode(data), errors, {
      disallowComments: true,
    })
    if (!tree || errors.length) throw invalid()
    unique(tree)
    const { sources } = manifest.parse(getNodeValue(tree))
    const names = new Set<string>(),
      paths = new Set<string>()
    for (const row of sources) {
      if (names.has(row.profile) || paths.has(row.path)) throw invalid()
      validatePath(row)
      names.add(row.profile)
      paths.add(row.path)
    }
    return { sources, digest }
  } catch {
    throw invalid()
  }
}

type Selection = {
  source: z.infer<typeof source>['source']
  profile: string
  path: string
  version?: string
  automatic: boolean
}
export function selections(args: DaemonArgs): Selection[] {
  const automatic = !!args['auto-checkpoint']
  const version = args['harness-version']
  if (args.sources !== undefined) {
    if (
      args.source !== undefined ||
      args.path !== undefined ||
      args.profile !== undefined ||
      version !== undefined ||
      automatic ||
      args.consent ||
      'profile-path' in args
    )
      throw new RangeError('Use --sources separately from single-profile options and historical import')
    return readSources(args.sources, args['sources-sha256']).sources.map((item) => ({
      source: item.source,
      profile: item.profile,
      path: item.path,
      version: 'harness_version' in item ? item.harness_version : undefined,
      automatic: 'auto_checkpoint' in item && item.auto_checkpoint === true,
    }))
  }
  if (args['sources-sha256'] !== undefined) throw new RangeError('Provide --sources with its SHA-256')
  const { source, profile, path } = args
  if (automatic && ((source !== 'claude-code' && source !== 'codex') || !path || !profile))
    throw new RangeError('--auto-checkpoint requires an authorized Claude Code or Codex profile')
  if (source === 'opencode' && (!openCodeVersion(version) || args.consent))
    throw new RangeError(
      'Choose --harness-version 1.19.6 or 2.6.7. Use import separately for earlier history.',
    )
  if (source === 'gemini-cli' && (version !== '0.74.1' || args.consent))
    throw new RangeError('Choose --harness-version 0.74.1. Use import separately for earlier history.')
  if (source !== 'opencode' && source !== 'gemini-cli' && version !== undefined)
    throw new RangeError('Daemon --harness-version requires OpenCode or Gemini CLI')
  if (source === undefined && path === undefined) return []
  if (
    !profile ||
    !path ||
    (source !== 'claude-code' && source !== 'codex' && source !== 'opencode' && source !== 'gemini-cli')
  )
    throw new RangeError('Provide a supported --source, --path and --profile')
  return [{ source, profile, path, version, automatic }]
}
