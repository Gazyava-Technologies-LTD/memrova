import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { array, decoder, ExportInputError, jsonLines, required, text } from './export-input.js'
import { gemini } from './gemini.js'
import { geminiExportVisibility } from './gemini-privacy.js'
import { openCodeV2 } from './opencode-v2.js'
import { allowed } from './privacy.js'
import { object } from './records.js'
import {
  atomic,
  ingest,
  prepareCache,
  report,
  type Accept,
  type ImportOptions,
  type Report,
  type SourceRecord,
} from './shared.js'

const exportSources = ['generic', 'chatgpt-web', 'claude-web', 'opencode', 'gemini-cli'] as const

export interface ExportOptions extends ImportOptions {
  source: (typeof exportSources)[number]
}

export type ExportRecord = Omit<SourceRecord, 'source' | 'origin' | 'kind' | 'cwd'> & {
  cwd?: string
}

const maxBytes = 64 * 1024 * 1024

function snapshot(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > maxBytes) throw new Error('Expected a bounded export file')
    const data = Buffer.alloc(info.size)
    for (let offset = 0; offset < data.length; ) {
      const count = readSync(fd, data, offset, data.length - offset, offset)
      if (!count) throw new Error('Export changed during read')
      offset += count
    }
    const after = fstatSync(fd)
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs)
      throw new Error('Export changed during read')
    return data
  } finally {
    closeSync(fd)
  }
}

function optional(value: unknown) {
  return typeof value === 'string' ? value : undefined
}

function* generic(data: Buffer): Generator<ExportRecord> {
  let seq = 0
  for (const raw of jsonLines(data)) {
    const row = object(raw)
    if (row.version !== 1) throw new Error('Unknown export record version')
    yield {
      conversation: required(row.conversation_id),
      key: required(row.message_id),
      role: required(row.role),
      time: row.timestamp,
      text: text(row.text),
      cwd: row.cwd === undefined ? undefined : required(row.cwd),
      parent: optional(row.parent_id),
      title: optional(row.title),
      model: optional(row.model),
      branch: optional(row.branch),
      seq: typeof row.seq === 'number' ? row.seq : seq,
    }
    seq++
  }
}

function* chatgpt(data: unknown, result: Report): Generator<ExportRecord> {
  for (const raw of array(data)) {
    const entry = object(raw)
    const conversation = required(entry.conversation_id ?? entry.id)
    const mapping = object(entry.mapping)
    if (entry.current_node === null) continue
    const visited = new Set<string>()
    const path: string[] = []
    for (let key: string | undefined = required(entry.current_node); key; ) {
      if (visited.has(key) || !Object.hasOwn(mapping, key)) throw new Error('Invalid conversation tree')
      visited.add(key)
      path.push(key)
      const node = object(mapping[key])
      key = node.parent === null ? undefined : required(node.parent)
    }
    let parent: string | undefined
    let seq = 0
    for (const key of path.reverse()) {
      const rawMessage = object(mapping[key]).message
      if (rawMessage === null) continue
      const message = object(rawMessage)
      const role = object(message.author).role
      if (role !== 'user' && role !== 'assistant') continue
      const metadata = message.metadata == null ? {} : object(message.metadata)
      if (
        metadata.is_visually_hidden_from_conversation ||
        metadata.is_user_system_message ||
        (message.recipient != null && message.recipient !== 'all')
      )
        continue
      const content = object(message.content)
      if (content.content_type !== 'text' && content.content_type !== 'multimodal_text') {
        result.attachmentsSkipped++
        continue
      }
      if (Array.isArray(metadata.attachments)) result.attachmentsSkipped += metadata.attachments.length
      const parts: string[] = []
      for (const part of array(content.parts)) {
        if (typeof part === 'string') parts.push(part)
        else result.attachmentsSkipped++
      }
      const text = parts.join('\n')
      if (!text.trim()) continue
      yield {
        conversation,
        key,
        role,
        time: message.create_time,
        text,
        seq: seq++,
        parent,
        title: optional(entry.title),
        model: optional(metadata.model_slug),
      }
      parent = key
    }
  }
}

function* claude(data: unknown, result: Report): Generator<ExportRecord> {
  for (const raw of array(data)) {
    const entry = object(raw)
    const conversation = required(entry.uuid)
    let parent: string | undefined
    let seq = 0
    for (const rawMessage of array(entry.chat_messages)) {
      const message = object(rawMessage)
      const key = required(message.uuid)
      const role = message.sender === 'human' ? 'user' : message.sender
      if (role !== 'user' && role !== 'assistant') continue
      for (const list of [message.attachments, message.files]) {
        if (Array.isArray(list)) result.attachmentsSkipped += list.length
      }
      const parts: string[] = []
      if (message.content === undefined) {
        parts.push(text(message.text))
      } else {
        for (const item of array(message.content)) {
          const block = object(item)
          if (block.type === 'text') parts.push(text(block.text))
          else result.attachmentsSkipped++
        }
      }
      const body = parts.join('\n')
      if (!body.trim()) continue
      yield {
        conversation,
        key,
        role,
        time: message.created_at,
        text: body,
        seq: seq++,
        parent,
        title: optional(entry.name),
      }
      parent = key
    }
  }
}

const openCodeParts = new Set([
  'text',
  'file',
  'reasoning',
  'tool',
  'subtask',
  'step-start',
  'step-finish',
  'snapshot',
  'patch',
  'agent',
  'retry',
  'compaction',
])

function flag(value: unknown): boolean {
  if (value !== undefined && typeof value !== 'boolean') throw new Error('Expected boolean')
  return value === true
}

export function* openCodeV1(data: unknown, options: ExportOptions, result: Report): Generator<ExportRecord> {
  const entry = object(data)
  const session = object(entry.info)
  if (session.version !== '1.19.6') throw new Error('Unsupported OpenCode session version')
  const conversation = required(session.id)
  const directory = required(session.directory)
  if (!isAbsolute(directory)) throw new Error('Expected an absolute session directory')
  const sessionAllowed = allowed(options, directory, conversation)
  const messages = array(entry.messages)

  // OpenCode's undo can hide a suffix without deleting it from the export.
  const revert = session.revert === undefined ? undefined : object(session.revert)
  const revertedMessage = revert === undefined ? undefined : required(revert.messageID)
  const last =
    revertedMessage === undefined
      ? messages.length
      : messages.findIndex((raw) => object(object(raw).info).id === revertedMessage)
  if (last < 0) throw new Error('Missing reverted message')
  const revertedPart = revert?.partID === undefined ? undefined : required(revert.partID)
  const visibleParts =
    revertedPart === undefined
      ? 0
      : array(object(messages[last]).parts).findIndex((raw) => object(raw).id === revertedPart)
  if (visibleParts < 0) throw new Error('Missing reverted part')

  const end = visibleParts > 0 ? last + 1 : last
  const seen = new Set<string>()
  for (let seq = 0; seq < end; seq++) {
    const message = object(messages[seq])
    const info = object(message.info)
    const key = required(info.id)
    const role = info.role
    if (info.sessionID !== conversation || seen.has(key) || (role !== 'user' && role !== 'assistant'))
      throw new Error('Unexpected OpenCode message identity or role')
    seen.add(key)
    const { created, completed } = object(info.time)
    if (typeof created !== 'number' || !Number.isSafeInteger(created) || created < 0)
      throw new Error('Expected a Unix millisecond timestamp')
    const body: string[] = []
    const parts = array(message.parts)
    const partial = seq === last
    for (const rawPart of partial ? parts.slice(0, visibleParts) : parts) {
      const part = object(rawPart)
      if (
        part.sessionID !== conversation ||
        part.messageID !== key ||
        !openCodeParts.has(required(part.type))
      )
        throw new Error('Unexpected OpenCode part identity or type')
      if (part.type === 'file') result.attachmentsSkipped++
      if (part.type === 'text') {
        const synthetic = flag(part.synthetic)
        const ignored = flag(part.ignored)
        if (!synthetic && !ignored) body.push(text(part.text))
      }
    }
    const cwd = role === 'assistant' ? required(object(info.path).cwd) : directory
    yield {
      conversation,
      key,
      role,
      seq,
      time: new Date(created).toISOString(),
      cwd: sessionAllowed ? cwd : directory,
      parent: role === 'assistant' ? required(info.parentID) : undefined,
      completed: typeof completed === 'number' && Number.isSafeInteger(completed) ? completed : undefined,
      skip:
        role === 'assistant' &&
        (flag(info.summary) || info.error != null || info.finish === 'content-filter'),
      text: body.join('\n'),
    }
  }
}

function* records(data: Buffer, options: ExportOptions, result: Report) {
  const { source } = options
  if (source === 'generic') {
    yield* generic(data)
    return
  }
  if (source === 'gemini-cli') {
    yield* gemini(data, options, result)
    return
  }
  const payload: unknown = JSON.parse(decoder.decode(data))
  if (source === 'chatgpt-web') yield* chatgpt(payload, result)
  else if (source === 'claude-web') yield* claude(payload, result)
  else if (object(object(payload).info).version === undefined) yield* openCodeV2(payload, result)
  else yield* openCodeV1(payload, options, result)
}

export function importExport(db: DatabaseSync, options: ExportOptions, accept: Accept) {
  if (options.importExisting !== true)
    throw new RangeError('Existing history import requires explicit consent')
  if (!exportSources.includes(options.source)) throw new RangeError('Unsupported export source')
  if (!isAbsolute(options.root) || !statSync(options.root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new RangeError('Provide an existing local project directory')
  }
  prepareCache(db, options)
  let data: Buffer
  try {
    data = snapshot(options.path)
  } catch {
    throw new RangeError('Cannot read export file. Choose an uncompressed file up to 64 MiB')
  }
  const result = report()
  const stream = records(data, options, result)
  for (;;) {
    const batch: ExportRecord[] = []
    try {
      while (batch.length < 128) {
        const item = stream.next()
        if (item.done) break
        batch.push(item.value)
      }
    } catch (error) {
      result.read++
      result.errors++
      result.stopped = error instanceof ExportInputError ? error.reason : 'unknown_format'
    }
    if (batch.length) {
      atomic(db, () => {
        const visibility = options.source === 'gemini-cli' ? geminiExportVisibility(db, options) : undefined
        for (const row of batch) {
          ingest(
            db,
            options,
            {
              ...row,
              source: options.source,
              cwd: row.cwd ?? options.root,
              kind: row.role === 'tool' ? 'tool_result' : 'text',
              origin: 'export',
              skip: row.skip || (row.cwd ? visibility?.hidden(row) : undefined),
            },
            result,
            accept,
          )
        }
      })
    }
    if (batch.length < 128) return result
  }
}
