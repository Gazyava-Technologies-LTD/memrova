import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  applyEdits,
  createScanner,
  getNodeValue,
  modify,
  parseTree,
  SyntaxKind,
  type Node,
  type ParseError,
} from 'jsonc-parser'
import { mcpArgs, type Entry, type OpenCodeVersion, type State } from './config.js'
import { read } from './files.js'

export function isOpenCodeVersion(value: unknown): value is OpenCodeVersion {
  return value === '1.19.6' || value === '2.6.7'
}

function document(before: string | undefined, pathname: string) {
  const bom = before?.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = before?.slice(bom.length) ?? '{}'
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma: true })
  if (!root || root.type !== 'object' || errors.length)
    throw new RangeError(`Invalid OpenCode JSON configuration: ${pathname}`)
  return { bom, text, root }
}

function member(object: Node, key: string, pathname: string) {
  if (object.type !== 'object') throw new RangeError(`Expected an OpenCode MCP object: ${pathname}`)
  const matches = object.children?.filter((property) => property.children?.[0]?.value === key) ?? []
  if (matches.length > 1) throw new RangeError(`Duplicate OpenCode MCP key ${key}: ${pathname}`)
  return matches[0]
}

function members(root: Node, version: OpenCodeVersion, pathname: string) {
  const path = version === '2.6.7' ? ['mcp', 'servers', 'memrova'] : ['mcp', 'memrova']
  const mcp = member(root, 'mcp', pathname)?.children?.[1]
  if (mcp) {
    const servers = member(mcp, 'servers', pathname)?.children?.[1]
    if (
      (version === '2.6.7' &&
        mcp.children?.some(({ children }) => !['servers', 'timeout'].includes(children?.[0]?.value))) ||
      (version === '1.19.6' &&
        servers?.type === 'object' &&
        !member(servers, 'type', pathname) &&
        !member(servers, 'enabled', pathname))
    )
      throw new RangeError(`OpenCode MCP settings use a different format: ${pathname}`)
  }
  const fields: Node[] = []
  let object = root
  for (const key of path) {
    const property = member(object, key, pathname)
    if (!property) break
    fields.push(property)
    object = property.children![1]!
  }
  return { path, fields, present: fields.length === path.length }
}

function token(text: string, start: number, end: number, ...kinds: SyntaxKind[]) {
  const scanner = createScanner(text)
  scanner.setPosition(start)
  for (
    let kind = scanner.scan();
    kind !== SyntaxKind.EOF && scanner.getTokenOffset() < end;
    kind = scanner.scan()
  ) {
    if (kinds.includes(kind)) return scanner.getTokenOffset()
  }
}

const endOf = (node: Node) => node.offset + node.length
const hasComment = (text: string, start: number, end: number) =>
  token(text, start, end, SyntaxKind.LineCommentTrivia, SyntaxKind.BlockCommentTrivia) !== undefined

function removeProperty(text: string, property: Node) {
  const parent = property.parent!
  const children = parent.children!
  const index = children.indexOf(property)
  const next = children[index + 1]
  const previous = children[index - 1]
  // Remove just the owned property and its separator. JSONC edit helpers can trim adjacent comments.
  const separator =
    token(text, endOf(property), next?.offset ?? endOf(parent) - 1, SyntaxKind.CommaToken) ??
    (previous && token(text, endOf(previous), property.offset, SyntaxKind.CommaToken))
  const edits = [{ offset: property.offset, length: property.length, content: '' }]
  if (separator !== undefined) edits.push({ offset: separator, length: 1, content: '' })
  return applyEdits(text, edits)
}

export async function openCodeMcp(
  profile: string,
  state: State,
  owned: boolean,
  removing: boolean,
): Promise<Entry> {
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
  const { bom, text, root } = document(before, pathname)
  const { path, fields, present } = members(root, harnessVersion, pathname)
  const entry = { feature: 'mcp', path: pathname, target: path.join('.') } as const
  if (
    other !== undefined &&
    !removing &&
    members(document(other, otherPath).root, harnessVersion, otherPath).present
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
  if (owned) {
    const property = present ? fields.at(-1) : undefined
    const value = property?.children?.[1]
    if (
      !property ||
      value?.children?.length !== Object.keys(expected).length ||
      !isDeepStrictEqual({ ...getNodeValue(value) }, expected) ||
      hasComment(text, property.offset, endOf(property))
    )
      return { ...entry, status: 'conflict', detail: 'Owned MCP entry was edited or removed' }
    if (!removing) return { ...entry, status: 'present' }

    let removingProperty = property
    for (const container of fields.slice(0, -1).reverse()) {
      const label = String(container.children![0]!.value)
      if (
        !state.created.mcp?.includes(label) ||
        container.children![1]!.children?.length !== 1 ||
        hasComment(text, container.offset, endOf(container))
      )
        break
      removingProperty = container
    }
    const deleteFile =
      state.created.mcp?.includes('file') &&
      removingProperty.parent === root &&
      root.children?.length === 1 &&
      !hasComment(text, 0, text.length)
    const after = deleteFile ? undefined : bom + removeProperty(text, removingProperty)
    return { ...entry, status: 'remove', change: { path: pathname, before, after } }
  }
  if (present)
    return { ...entry, status: 'conflict', detail: 'The profile already has an unmanaged Memrova server' }
  if (removing) return { ...entry, status: 'missing' }

  state.openCodeConfig = file
  const created = [...(before === undefined ? ['file'] : []), ...path.slice(fields.length, -1)]
  const options =
    before === undefined
      ? { formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' } }
      : { getInsertionIndex: () => 0 }
  const content = applyEdits(text, modify(text, path, expected, options))
  const after = bom + content + (before === undefined ? '\n' : '')
  return { ...entry, status: 'add', created, change: { path: pathname, before, after } }
}
