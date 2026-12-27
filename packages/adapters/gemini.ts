import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { extname } from 'node:path'
import { array, decoder, jsonLines, required, text } from './export-input.js'
import type { ExportOptions, ExportRecord } from './exports.js'
import { allowed } from './privacy.js'
import { object } from './records.js'
import type { Report } from './shared.js'

type Row = ReturnType<typeof object>
const projectHash = (root: string) => createHash('sha256').update(root).digest('hex')
const nativeSessionContext = /^<session_context>\r?\nThis is the Gemini CLI\./
const workspaceHeading = '- **Workspace Directories:**'
const workspaceDirectories =
  /^- \*\*Workspace Directories:\*\*\r?\n([\s\S]*?)\r?\n- \*\*Directory Structure:\*\*/m

function addWorkspaceDirectories(directories: Set<string>, content: unknown) {
  for (const part of Array.isArray(content) ? content : [content]) {
    const value = typeof part === 'string' ? part : (part as { text?: unknown } | null)?.text
    if (typeof value !== 'string') continue
    const trimmed = value.trimStart()
    if (!nativeSessionContext.test(trimmed) && !trimmed.startsWith(workspaceHeading)) continue
    // At startup 0.74.1 records --include-directories in the context message,
    // without setting the session's directories metadata. An absent tree makes
    // that workspace ambiguous, so include an invalid directory to deny it.
    const listed = workspaceDirectories.exec(trimmed)?.[1]
    for (const line of (listed ?? '').split(/\r?\n/))
      directories.add(line.startsWith('  - ') ? line.slice(4) : '')
  }
}

function addMessages(messages: Map<string, Row>, input: unknown, directories: Set<string>) {
  for (const raw of array(input)) {
    const message = object(raw)
    if (!['user', 'gemini', 'info', 'warning', 'error'].includes(required(message.type)))
      throw new Error('Unknown Gemini message role')
    if (message.type === 'user') addWorkspaceDirectories(directories, message.content)
    messages.set(required(message.id), message)
  }
}

function applyPatch(messages: Map<string, Row>, raw: unknown, directories: Set<string>) {
  const patch = object(raw)
  const update = (row: Row) => {
    const message = messages.get(required(row.id))
    if (message && row.content !== undefined) {
      if (message.type === 'user') addWorkspaceDirectories(directories, row.content)
      message.content = row.content
      delete message.displayContent
    }
  }
  const updates = patch.updates === undefined ? [] : array(patch.updates).map(object)
  for (const row of updates) {
    if (Object.keys(row).some((key) => !['id', 'content', 'toolCalls'].includes(key)))
      throw new Error('Unexpected Gemini message update')
  }
  if (patch.id !== undefined) update(patch)
  else if (patch.content !== undefined || patch.toolCalls !== undefined) throw new Error('Missing patch ID')
  for (const row of updates) update(row)
  if (patch.removeIds !== undefined) for (const key of array(patch.removeIds)) messages.delete(required(key))
  if (patch.orderIds !== undefined) {
    const ids = new Set(array(patch.orderIds).map(required))
    for (const key of ids) {
      const message = messages.get(key)
      if (!message) continue
      messages.delete(key)
      messages.set(key, message)
    }
  }
  // Tool output patches never change the text projection.
  for (const key of Object.keys(patch)) {
    if (!['id', 'content', 'toolCalls', 'updates', 'removeIds', 'orderIds'].includes(key))
      throw new Error('Unexpected Gemini session patch')
  }
}

function readSession(data: Buffer, path: string) {
  const extension = extname(path).toLowerCase()
  if (extension !== '.json' && extension !== '.jsonl') throw new Error('Unknown Gemini session file')
  const input = extension === '.jsonl' ? jsonLines(data, true) : [JSON.parse(decoder.decode(data))].values()
  const header = object(input.next().value)
  const conversation = required(header.sessionId)
  const hash = required(header.projectHash)
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid Gemini project hash')

  const messages = new Map<string, Row>()
  const directories = new Set<string>()
  let subagent = false
  const setMetadata = (metadata: Row) => {
    if (
      (metadata.sessionId !== undefined && metadata.sessionId !== conversation) ||
      (metadata.projectHash !== undefined && metadata.projectHash !== hash) ||
      (metadata.kind !== undefined && metadata.kind !== 'main' && metadata.kind !== 'subagent')
    )
      throw new Error('Unexpected Gemini session metadata')
    const fields = [
      'sessionId',
      'projectHash',
      'kind',
      'directories',
      'summary',
      'startTime',
      'lastUpdated',
      'memoryScratchpad',
      'messages',
    ]
    if (Object.keys(metadata).some((key) => !fields.includes(key)))
      throw new Error('Unknown Gemini session metadata field')
    subagent ||= metadata.kind === 'subagent'
    if (metadata.directories !== undefined) {
      for (const raw of array(metadata.directories)) directories.add(required(raw))
    }
    if (metadata.messages !== undefined) {
      messages.clear()
      addMessages(messages, metadata.messages, directories)
    }
  }
  if (extension === '.json' && header.messages === undefined) throw new Error('Missing Gemini messages')
  setMetadata(header)

  // Replay the complete file before exposing records. The last line can remove any earlier turn.
  for (const raw of input) {
    const row = object(raw)
    if (Object.hasOwn(row, '$rewindTo')) {
      const key = required(row.$rewindTo)
      if (Object.keys(row).length !== 1) throw new Error('Unexpected Gemini rewind record')
      if (!messages.has(key)) messages.clear()
      else {
        let removing = false
        for (const id of messages.keys()) {
          removing ||= id === key
          if (removing) messages.delete(id)
        }
      }
    } else if (Object.hasOwn(row, '$patch')) {
      if (Object.keys(row).length !== 1) throw new Error('Unexpected Gemini patch record')
      applyPatch(messages, row.$patch, directories)
    } else if (Object.hasOwn(row, '$set')) {
      if (Object.keys(row).length !== 1) throw new Error('Unexpected Gemini metadata record')
      setMetadata(object(row.$set))
    } else {
      addMessages(messages, [row], directories)
    }
  }
  return { conversation, hash, directories, messages, subagent }
}

const toolParts = ['functionCall', 'functionResponse', 'executableCode', 'codeExecutionResult']
const internalText =
  /<(?:session_context|hook_context|state_snapshot|intent_summary)\b|&lt;memrova-(?:context|internal)\b/i

// Headless 0.74.1 joins escaped SessionStart context and the real user
// prompt in one part. Only recover text after a complete leading envelope.
function originalPrompt(value: string) {
  if (!value.startsWith('<hook_context>')) return value
  const separator = '</hook_context>\n\n'
  const end = value.indexOf(separator)
  if (end < 0 || value.indexOf('<', 1) !== end) return ''
  return value.slice(end + separator.length)
}

function visibleText(content: unknown, user: boolean, result: Report) {
  const visible: string[] = []
  for (const item of Array.isArray(content) ? content : [content]) {
    let value: string
    if (typeof item === 'string') value = item
    else {
      const part = object(item)
      if (Object.hasOwn(part, 'inlineData') || Object.hasOwn(part, 'fileData')) {
        result.attachmentsSkipped++
        continue
      }
      if (part.thought === true || toolParts.some((key) => Object.hasOwn(part, key))) continue
      if (part.thought !== undefined && part.thought !== false) throw new Error('Invalid thought flag')
      value = text(part.text)
    }
    if (user) value = originalPrompt(value)
    const trimmed = value.trimStart()
    if (user && trimmed.startsWith('Content from @')) {
      result.attachmentsSkipped++
      break
    }
    if (user && trimmed.startsWith(workspaceHeading)) continue
    if (!internalText.test(value) && (!user || !/^[/?]/.test(trimmed))) visible.push(value)
  }
  return visible.join('\n')
}

export function* gemini(data: Buffer, options: ExportOptions, result: Report): Generator<ExportRecord> {
  const { conversation, hash, directories, messages, subagent } = readSession(data, options.path)
  const inProject = hash === projectHash(options.root) || hash === projectHash(realpathSync(options.root))
  const allowedScope =
    inProject && [...directories].every((directory) => allowed(options, directory, conversation))
  let seq = 0
  for (const [key, message] of messages) {
    const { type } = message
    if (type === 'info' || type === 'warning' || type === 'error') continue
    const user = type === 'user'
    yield {
      conversation,
      key,
      seq: seq++,
      role: user ? 'user' : 'assistant',
      time: required(message.timestamp),
      cwd: allowedScope ? options.root : '',
      text: visibleText(user ? (message.displayContent ?? message.content) : message.content, user, result),
      skip: subagent,
    }
  }
}
