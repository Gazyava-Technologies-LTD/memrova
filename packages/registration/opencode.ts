import { join } from 'node:path'
import type { Node } from 'jsonc-parser'
import { mcpArgs, type Entry, type OpenCodeVersion, type State } from './config.js'
import { read } from './files.js'
import { document, member, members, planJsoncMcp } from './jsonc-mcp.js'

export function isOpenCodeVersion(value: unknown): value is OpenCodeVersion {
  return value === '1.19.6' || value === '2.6.7'
}

function openCodeMembers(root: Node, version: OpenCodeVersion, pathname: string) {
  const path = version === '2.6.7' ? ['mcp', 'servers', 'memrova'] : ['mcp', 'memrova']
  const mcp = member(root, 'mcp', pathname, 'OpenCode')?.children?.[1]
  if (mcp) {
    const servers = member(mcp, 'servers', pathname, 'OpenCode')?.children?.[1]
    if (
      (version === '2.6.7' &&
        mcp.children?.some(({ children }) => !['servers', 'timeout'].includes(children?.[0]?.value))) ||
      (version === '1.19.6' &&
        servers?.type === 'object' &&
        !member(servers, 'type', pathname, 'OpenCode') &&
        !member(servers, 'enabled', pathname, 'OpenCode'))
    )
      throw new RangeError(`OpenCode MCP settings use a different format: ${pathname}`)
  }
  return members(root, path, pathname, 'OpenCode')
}

export async function openCodeMcp(profile: string, state: State, removing: boolean): Promise<Entry> {
  const { harnessVersion } = state
  if (!harnessVersion) throw new RangeError('OpenCode registration requires an explicit harness version')
  const jsonPath = join(profile, 'opencode.json')
  const jsoncPath = join(profile, 'opencode.jsonc')
  const [json, jsonc] = await Promise.all([
    removing && state.openCodeConfig === 'opencode.jsonc' ? undefined : read(jsonPath),
    removing && state.openCodeConfig === 'opencode.json' ? undefined : read(jsoncPath),
  ])
  const file =
    state.openCodeConfig ?? (json === undefined && jsonc !== undefined ? 'opencode.jsonc' : 'opencode.json')
  const pathname = file === 'opencode.json' ? jsonPath : jsoncPath
  const before = file === 'opencode.json' ? json : jsonc
  const other = file === 'opencode.json' ? jsonc : json
  const otherPath = file === 'opencode.json' ? jsoncPath : jsonPath
  const doc = document(before, pathname, 'OpenCode', true)
  const { path } = openCodeMembers(doc.root, harnessVersion, pathname)
  const entry = { feature: 'mcp', path: pathname, target: path.join('.') } as const
  if (
    other !== undefined &&
    !removing &&
    openCodeMembers(document(other, otherPath, 'OpenCode', true).root, harnessVersion, otherPath).present
  )
    return {
      ...entry,
      path: otherPath,
      status: 'conflict',
      detail: 'The other OpenCode configuration contains a Memrova server',
    }

  const command = [state.node, ...mcpArgs(state)]
  const expected =
    harnessVersion === '2.6.7'
      ? { type: 'local', command, disabled: false, protocol: 'legacy', codemode: false }
      : { type: 'local', command, enabled: true }
  const result = planJsoncMcp(doc, path, expected, state.created.mcp, removing)
  if (result.status === 'add') state.openCodeConfig = file
  return result
}
