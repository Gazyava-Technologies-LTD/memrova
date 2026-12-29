import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { extname } from 'node:path'
import { array, decoder, jsonLines, required, text } from './export-input.js'
import type { ExportOptions, ExportRecord } from './exports.js'
import { allowed } from './privacy.js'
import { object } from './records.js'
import type { Report } from './shared.js'

type Row = ReturnType<typeof object>
const replayBatch = 128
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

function addMessage(messages: Map<string, Row>, message: Row, directories: Set<string>) {
  if (!['user', 'gemini', 'info', 'warning', 'error'].includes(required(message.type)))
    throw new Error('Unknown Gemini message role')
  if (message.type === 'user') addWorkspaceDirectories(directories, message.content)
  messages.set(required(message.id), message)
}

function* applyPatch(messages: Map<string, Row>, raw: unknown, directories: Set<string>) {
  const patch = object(raw)
  const update = (row: Row) => {
    const message = messages.get(required(row.id))
    if (message && row.content !== undefined) {
      if (message.type === 'user') addWorkspaceDirectories(directories, row.content)
      message.content = row.content
      delete message.displayContent
    }
  }
  if (patch.id !== undefined) update(patch)
  else if (patch.content !== undefined || patch.toolCalls !== undefined) throw new Error('Missing patch ID')
  let processed = 0
  for (const item of patch.updates === undefined ? [] : array(patch.updates)) {
    const row = object(item)
    if (Object.keys(row).some((key) => !['id', 'content', 'toolCalls'].includes(key)))
      throw new Error('Unexpected Gemini message update')
    update(row)
    if (++processed % replayBatch === 0) yield
  }
  if (patch.removeIds !== undefined)
    for (const key of array(patch.removeIds)) {
      messages.delete(required(key))
      if (++processed % replayBatch === 0) yield
    }
  if (patch.orderIds !== undefined) {
    const seen = new Set<string>()
    for (const rawId of array(patch.orderIds)) {
      if (++processed % replayBatch === 0) yield
      const key = required(rawId)
      if (seen.has(key)) continue
      seen.add(key)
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

function* readSession(data: Buffer, path: string) {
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
  function* setMetadata(metadata: Row) {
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
    let processed = 0
    if (metadata.directories !== undefined) {
      for (const raw of array(metadata.directories)) {
        directories.add(required(raw))
        if (++processed % replayBatch === 0) yield
      }
    }
    if (metadata.messages !== undefined) {
      messages.clear()
      for (const raw of array(metadata.messages)) {
        addMessage(messages, object(raw), directories)
        if (++processed % replayBatch === 0) yield
      }
    }
  }
  if (extension === '.json' && header.messages === undefined) throw new Error('Missing Gemini messages')
  yield* setMetadata(header)

  // Replay the complete file before exposing records. The last line can remove any earlier turn.
  let processed = 0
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
          if (++processed % replayBatch === 0) yield
        }
      }
    } else if (Object.hasOwn(row, '$patch')) {
      if (Object.keys(row).length !== 1) throw new Error('Unexpected Gemini patch record')
      yield* applyPatch(messages, row.$patch, directories)
    } else if (Object.hasOwn(row, '$set')) {
      if (Object.keys(row).length !== 1) throw new Error('Unexpected Gemini metadata record')
      yield* setMetadata(object(row.$set))
    } else {
      addMessage(messages, row, directories)
    }
    if (++processed % replayBatch === 0) yield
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

export function* replayGemini(
  data: Buffer,
  options: ExportOptions,
  result: Report,
): Generator<ExportRecord | undefined, { conversation: string; directories: ReadonlySet<string> }> {
  const { conversation, hash, directories, messages, subagent } = yield* readSession(data, options.path)
  let allowedScope = hash === projectHash(options.root) || hash === projectHash(realpathSync(options.root))
  let processed = 0
  for (const directory of directories) {
    if (!allowedScope || !allowed(options, directory, conversation)) {
      allowedScope = false
      break
    }
    if (++processed % replayBatch === 0) yield
  }
  let seq = 0
  for (const [key, message] of messages) {
    if (++processed % replayBatch === 0) yield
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
  return { conversation, directories }
}

export function* gemini(data: Buffer, options: ExportOptions, result: Report): Generator<ExportRecord> {
  for (const row of replayGemini(data, options, result)) if (row) yield row
}
