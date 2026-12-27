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
import type { Entry } from './config.js'

export function document(
  before: string | undefined,
  pathname: string,
  harness: string,
  allowTrailingComma: boolean,
) {
  const bom = before?.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = before?.slice(bom.length) ?? '{}'
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma })
  if (!root || root.type !== 'object' || errors.length)
    throw new RangeError(`Invalid ${harness} JSON configuration: ${pathname}`)
  return { before, pathname, harness, bom, text, root }
}

export function member(object: Node, key: string, pathname: string, harness: string) {
  if (object.type !== 'object') throw new RangeError(`Expected an ${harness} MCP object: ${pathname}`)
  const matches = object.children?.filter((property) => property.children?.[0]?.value === key) ?? []
  if (matches.length > 1) throw new RangeError(`Duplicate ${harness} MCP key ${key}: ${pathname}`)
  return matches[0]
}

export function members(root: Node, path: string[], pathname: string, harness: string) {
  const fields: Node[] = []
  let object = root
  for (const key of path) {
    const property = member(object, key, pathname, harness)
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

export const endOf = (node: Node) => node.offset + node.length
export const hasComment = (text: string, start: number, end: number) =>
  token(text, start, end, SyntaxKind.LineCommentTrivia, SyntaxKind.BlockCommentTrivia) !== undefined

export function removeProperty(text: string, property: Node) {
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

export function planJsoncMcp(
  doc: ReturnType<typeof document>,
  path: string[],
  expected: Record<string, unknown>,
  createdKeys: string[] | undefined,
  removing: boolean,
): Entry {
  const { before, pathname, harness, bom, text, root } = doc
  const { fields, present } = members(root, path, pathname, harness)
  const entry = { feature: 'mcp', path: pathname, target: path.join('.') } as const
  if (createdKeys) {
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
        !createdKeys.includes(label) ||
        container.children![1]!.children?.length !== 1 ||
        hasComment(text, container.offset, endOf(container))
      )
        break
      removingProperty = container
    }
    const deleteFile =
      createdKeys.includes('file') &&
      removingProperty.parent === root &&
      root.children?.length === 1 &&
      !hasComment(text, 0, text.length)
    const after = deleteFile ? undefined : bom + removeProperty(text, removingProperty)
    return { ...entry, status: 'remove', change: { path: pathname, before, after } }
  }
  if (present)
    return { ...entry, status: 'conflict', detail: 'The profile already has an unmanaged Memrova server' }
  if (removing) return { ...entry, status: 'missing' }

  const created = [...(before === undefined ? ['file'] : []), ...path.slice(fields.length, -1)]
  const options =
    before === undefined
      ? { formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' } }
      : { getInsertionIndex: () => 0 }
  const content = applyEdits(text, modify(text, path, expected, options))
  const after = bom + content + (before === undefined ? '\n' : '')
  return { ...entry, status: 'add', created, change: { path: pathname, before, after } }
}
