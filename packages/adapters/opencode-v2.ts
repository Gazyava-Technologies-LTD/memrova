import { isAbsolute } from 'node:path'
import { array, required, text } from './export-input.js'
import type { ExportRecord } from './exports.js'
import { object } from './records.js'
import type { Report } from './shared.js'

const internalTypes = new Set([
  'agent-switched',
  'model-switched',
  'location-switched',
  'synthetic',
  'system',
  'skill',
  'shell',
  'compaction',
  'idle',
])

function date(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Expected an OpenCode millisecond timestamp')
  return new Date(value).toISOString()
}

// OpenCode 2.6.7 SessionTransfer exports an ordered snapshot with no wire version.
export function openCodeV2(data: unknown, result: Report): ExportRecord[] {
  const entry = object(data)
  const info = object(entry.info)
  const conversation = required(info.id)
  required(info.projectID)
  date(object(info.time).created)
  const location = object(info.location)
  const cwd = required(location.directory)
  if (!isAbsolute(cwd) || cwd.startsWith('/[redacted:session-directory:'))
    throw new Error('Expected the original absolute session directory')
  const title = info.title === undefined ? undefined : text(info.title)
  const messages = array(entry.messages).map(object)
  // The final location alone cannot establish the provenance of a moved session or a fork.
  const skip =
    location.workspaceID !== undefined ||
    info.parentID !== undefined ||
    info.fork !== undefined ||
    messages.some((message) => message.type === 'location-switched')

  const revert = info.revert === undefined ? undefined : required(object(info.revert).messageID)
  const end = revert === undefined ? messages.length : messages.findIndex((message) => message.id === revert)
  if (end < 0) throw new Error('Missing OpenCode revert boundary')

  const seen = new Set<string>()
  const records: ExportRecord[] = []
  let attachmentsSkipped = 0
  for (let seq = 0; seq < end; seq++) {
    const message = messages[seq]!
    const key = required(message.id)
    if (seen.has(key)) throw new Error('Duplicate OpenCode message identity')
    seen.add(key)
    const role = required(message.type)
    const timestamps = object(message.time)
    const time = date(timestamps.created)
    if (internalTypes.has(role)) continue

    const common = { conversation, key, seq, time, cwd, title, skip }
    if (role === 'user') {
      const body = text(message.text)
      if (message.files !== undefined) attachmentsSkipped += array(message.files).length
      records.push({ ...common, role, text: body })
    } else if (role === 'assistant') {
      const completed = Date.parse(date(timestamps.completed))
      if (message.error != null || message.finish === 'content-filter') continue
      const model = required(object(message.model).id)
      const body: string[] = []
      for (const rawPart of array(message.content)) {
        const part = object(rawPart)
        if (part.type === 'text') body.push(text(part.text))
        else if (part.type !== 'reasoning' && part.type !== 'tool')
          throw new Error('Unknown OpenCode assistant content type')
      }
      records.push({ ...common, role, text: body.join('\n'), model, completed })
    } else {
      throw new Error('Unknown OpenCode message type')
    }
  }
  result.attachmentsSkipped += attachmentsSkipped
  return records
}
