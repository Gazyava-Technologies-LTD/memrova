import { hash, type Report, type SourceRecord } from './shared.js'

type ObjectMap = Record<string, unknown>
export function object(value: unknown): ObjectMap {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Expected object')
  return value as ObjectMap
}

const string = (value: unknown) => (typeof value === 'string' ? value : '')
function required(value: unknown) {
  const text = string(value)
  if (!text) throw new Error('Missing source metadata')
  return text
}

function blocks(value: unknown, result: Report): { kind: SourceRecord['kind']; text: string } {
  if (typeof value === 'string') return { kind: 'text', text: value }
  if (!Array.isArray(value)) throw new Error('Expected content blocks')
  const parts: string[] = []
  let kind: SourceRecord['kind'] = 'text'
  for (const item of value) {
    const part = object(item)
    switch (part.type) {
      case 'input_text':
      case 'output_text':
      case 'text':
        parts.push(string(part.text))
        break
      case 'tool_use':
        // Never serialize opaque tool input objects or binary values.
        kind = 'tool_call'
        parts.push(required(part.name))
        break
      case 'tool_result':
        kind = 'tool_result'
        if (typeof part.content === 'string') parts.push(part.content)
        else if (Array.isArray(part.content)) {
          for (const entry of part.content) {
            const resultBlock = object(entry)
            if (resultBlock.type === 'text') parts.push(string(resultBlock.text))
            else result.attachmentsSkipped++
          }
        }
        break
      case 'thinking':
      case 'redacted_thinking':
      case 'server_tool_use':
        break
      case 'image':
      case 'document':
      case 'input_image':
      case 'input_audio':
        result.attachmentsSkipped++
        break
      default:
        throw new Error('Unknown content type')
    }
  }
  return { kind, text: parts.join('\n') }
}

export function claude(line: ObjectMap, result: Report, seq: number): SourceRecord | undefined {
  switch (line.type) {
    // Transport diagnostics can contain duplicate prompts, tools and system data.
    case 'session-owner':
    case 'tools-used':
    case 'call-started':
    case 'api-request-route':
    case 'api-request-shape':
    case 'api-request-blob':
    case 'api-request':
    case 'atis-latch':
    case 'cost-state':
    case 'file-history-snapshot':
    case 'progress':
    case 'queue-operation':
    case 'summary':
    case 'last-prompt':
    case 'permission-mode':
    case 'custom-title':
    case 'ai-title':
    case 'agent-name':
    case 'agent-color':
    case 'label':
    case 'mode':
    case 'system':
    case 'attachment':
    case 'pr-link':
    case 'tag':
    case 'worktree-state':
      if (line.type === 'attachment') result.attachmentsSkipped++
      return
    case 'user':
    case 'assistant':
      break
    default:
      throw new Error('Unknown transcript entry')
  }
  const message = object(line.message)
  if (message.role !== undefined && message.role !== line.type) throw new Error('Unsupported message role')
  const content = blocks(message.content, result)
  return {
    ...content,
    source: 'claude-code',
    origin: 'log',
    seq,
    role: content.kind === 'tool_result' ? 'tool' : line.type,
    conversation: required(line.sessionId),
    cwd: required(line.cwd),
    key: required(line.uuid),
    parent: string(line.parentUuid),
    time: line.timestamp,
    model: string(message.model),
    branch: string(line.gitBranch),
    skip: !!(line.isMeta || line.isCompactSummary || line.origin === 'internal' || line.context_id),
  }
}

interface Session {
  conversation: string
  cwd: string
  branch: string
  model: string
}

export function session(meta: ObjectMap, turn?: ObjectMap): Session {
  if (meta.type !== 'session_meta') throw new Error('Expected Codex session metadata')
  const data = object(meta.payload)
  const context = turn ? object(turn.payload) : {}
  return {
    conversation: required(data.id),
    cwd: required(context.cwd ?? data.cwd),
    branch: data.git ? string(object(data.git).branch) : '',
    model: string(context.model),
  }
}

export function codex(
  line: ObjectMap,
  state: Session,
  result: Report,
  seq: number,
): SourceRecord | undefined {
  switch (line.type) {
    case 'event_msg':
    case 'compacted':
    case 'runtime_metrics':
    case 'world_state':
    case 'token_usage_record':
      return
    case 'response_item':
      break
    default:
      throw new Error('Unknown rollout entry')
  }
  const payload = object(line.payload)
  let kind: SourceRecord['kind'] = 'text'
  let role = string(payload.role)
  let text: string
  switch (payload.type) {
    case 'message':
    case 'agent_message':
      if (payload.type === 'agent_message') role = 'assistant'
      text = blocks(payload.content, result).text
      break
    case 'function_call':
    case 'custom_tool_call':
      role = 'assistant'
      kind = 'tool_call'
      text = required(payload.name)
      break
    case 'function_call_output':
    case 'custom_tool_call_output':
      role = 'tool'
      kind = 'tool_result'
      text = blocks(payload.output, result).text
      break
    case 'reasoning':
    case 'web_search_call':
    case 'additional_tools':
    case 'tool_search_call':
    case 'tool_search_output':
    case 'compaction':
    case 'configuration_update':
    case 'compaction_trigger':
    case 'context_compaction':
    case 'image_generation_call':
    case 'local_shell_call':
      return
    default:
      throw new Error('Unknown rollout item')
  }
  if (!['assistant', 'user', 'system', 'tool', 'developer'].includes(role))
    throw new Error('Unsupported message role')
  const key =
    string(payload.id) ||
    (payload.call_id ? hash(payload.type, payload.call_id) : hash(seq, line.timestamp, role, text))
  return {
    ...state,
    source: 'codex',
    origin: 'log',
    seq,
    key,
    time: line.timestamp,
    role,
    kind,
    text,
    skip: !!(
      role === 'developer' ||
      role === 'system' ||
      (role === 'user' &&
        /^\s*<(?:environment_context|skills_instructions|permissions instructions|app-context)\b/i.test(
          text,
        )) ||
      line.context_id ||
      payload.context_id ||
      payload.origin === 'internal' ||
      line.origin === 'internal'
    ),
  }
}
