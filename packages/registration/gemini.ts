import { join } from 'node:path'
import { mcpArgs, type Entry, type State } from './config.js'
import { read } from './files.js'
import { document, member, planJsoncMcp } from './jsonc-mcp.js'

export function geminiSubstitution(pathname: string) {
  return /\$(?:\w+|\{[^}]+\})/.test(pathname) || (process.platform === 'win32' && /%\w+%/.test(pathname))
}

export async function geminiMcp(profile: string, state: State, removing: boolean): Promise<Entry> {
  const pathname = join(profile, 'settings.json')
  const before = await read(pathname)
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
