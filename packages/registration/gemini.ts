import { join } from 'node:path'
import { applyEdits, getNodeValue, modify, type Node } from 'jsonc-parser'
import { isDeepStrictEqual } from 'node:util'
import { hookArgs, shell, mcpArgs, type Entry, type State } from './config.js'
import { read } from './files.js'
import { document, member, members, planJsoncMcp, removeProperty, hasComment, endOf } from './jsonc-mcp.js'

export function geminiSubstitution(pathname: string) {
  return /\$(?:\w+|\{[^}]+\})/.test(pathname) || (process.platform === 'win32' && /%\w+%/.test(pathname))
}

function geminiMcp(pathname: string, before: string | undefined, state: State, removing: boolean): Entry {
  if (before?.startsWith('\uFEFF'))
    throw new RangeError(`Gemini CLI settings require UTF-8 without a BOM: ${pathname}`)
  const doc = document(before, pathname, 'Gemini CLI', false)
  const path = ['mcpServers', 'memrova']
  if (!removing) {
    const policy = member(doc.root, 'mcp', pathname, 'Gemini CLI')?.children?.[1]
    if (policy) {
      const allowed = member(policy, 'allowed', pathname, 'Gemini CLI')?.children?.[1]
      const excluded = member(policy, 'excluded', pathname, 'Gemini CLI')?.children?.[1]
      if (
        (allowed?.type === 'array' && !allowed.children?.some((server) => server.value === 'memrova')) ||
        (excluded?.type === 'array' && excluded.children?.some((server) => server.value === 'memrova'))
      )
        return {
          feature: 'mcp',
          path: pathname,
          target: path.join('.'),
          status: 'conflict',
          detail: 'The selected Gemini CLI profile blocks the Memrova server',
        }
    }
  }
  const expected = { command: state.node, args: mcpArgs(state) }
  return planJsoncMcp(doc, path, expected, state.created.mcp, removing)
}

function geminiHook(pathname: string, before: string | undefined, state: State, removing: boolean): Entry {
  const { root, text } = document(before, pathname, 'Gemini CLI', false)
  const path = ['hooks', 'SessionStart']
  const entry = { feature: 'hook', path: pathname, target: path.join('.') } as const
  const conflict = (detail: string): Entry => ({ ...entry, status: 'conflict', detail })
  const get = (node: Node, key: string) => member(node, key, pathname, 'Gemini CLI')?.children?.[1]
  const command = [state.node, ...hookArgs(state)].map(shell).join(' ')
  const name = 'memrova'
  const expected = { matcher: '*', hooks: [{ type: 'command', name, command, timeout: 5000 }] }
  const policy = get(root, 'hooksConfig')
  if (!removing) {
    if (process.platform !== 'linux') return conflict('The Gemini CLI startup command requires Linux')
    const enabled = policy && get(policy, 'enabled')
    const disabled = policy && get(policy, 'disabled')
    if (
      (enabled && enabled.value !== true) ||
      (disabled &&
        (disabled.type !== 'array' ||
          disabled.children?.some((item) => item.value === name || item.value === command)))
    )
      return conflict('Gemini CLI has disabled Memrova startup hooks')
  }
  const { fields, present } = members(root, path, pathname, 'Gemini CLI')
  const array = present ? fields[1]!.children![1]! : undefined
  if (array && array.type !== 'array') return conflict('Expected a Gemini CLI SessionStart array')
  const matches: Node[] = []
  for (const group of array?.children ?? []) {
    const hooks = get(group, 'hooks')
    if (hooks?.type !== 'array') return conflict('Expected a Gemini CLI hook group')
    if (
      hooks.children?.some(
        (item) => get(item, 'name')?.value === name || get(item, 'command')?.value === command,
      )
    )
      matches.push(group)
  }
  const created = state.created.hook
  if (created) {
    const group = matches[0]
    if (
      matches.length !== 1 ||
      !group ||
      hasComment(text, group.offset, endOf(group)) ||
      group.children?.length !== 2 ||
      get(group, 'hooks')?.children?.[0]?.children?.length !== 4 ||
      !isDeepStrictEqual(JSON.parse(JSON.stringify(getNodeValue(group))), expected)
    )
      return conflict('Owned Gemini CLI hook was edited, duplicated or removed')
    if (!removing) return { ...entry, status: 'present' }
    let target = group
    for (const field of fields.slice().reverse()) {
      const container = field.children![1]!
      if (
        !created.includes(String(field.children![0]!.value)) ||
        container.children?.length !== 1 ||
        hasComment(text, field.offset, endOf(field))
      )
        break
      target = field
    }
    const emptyFile =
      state.created.mcp?.includes('file') &&
      target.parent === root &&
      root.children?.length === 1 &&
      !hasComment(text, 0, text.length)
    const after = emptyFile ? undefined : removeProperty(text, target)
    return { ...entry, status: 'remove', change: { path: pathname, before, after } }
  }
  if (matches.length) return conflict('An unmanaged Memrova start hook already exists')
  if (removing) return { ...entry, status: 'missing' }
  const edits = modify(text, [...path, 0], expected, { isArrayInsertion: true, getInsertionIndex: () => 0 })
  return {
    ...entry,
    status: 'add',
    created: path.slice(fields.length),
    change: { path: pathname, before, after: applyEdits(text, edits) },
  }
}

// Gemini stores both features in one JSONC document. Compute the second
// edit on the first result and commit one compare-and-replace with one backup.
export async function geminiSettings(
  profile: string,
  state: State,
  removing: boolean,
  enabled: boolean,
): Promise<Entry[]> {
  const path = join(profile, 'settings.json')
  const before = await read(path)
  const mcp = geminiMcp(path, before, state, removing)
  const requested = !!state.created.hook || (!removing && enabled)
  if (!requested)
    return [
      mcp,
      { feature: 'hook', status: 'unsupported', path, detail: 'Optional startup hook is not registered' },
    ]
  const combined = geminiHook(path, mcp.change ? mcp.change.after : before, state, removing)
  if (combined.change) {
    mcp.change = { path, before, after: combined.change.after }
    delete combined.change
  }
  return [mcp, combined]
}
