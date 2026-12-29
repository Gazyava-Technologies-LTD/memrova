import type { DatabaseSync } from 'node:sqlite'
import { allowed, redact } from './privacy.js'
import { hash, type ImportOptions, type SourceRecord } from './shared.js'

export interface CodexTurn {
  conversation: string
  user: string
  reply: string
  userHash: string
  replyHash: string
  commands: { id: string; digest: string }[]
}

type Dict = Record<string, unknown>
type Progress = Partial<CodexTurn> & {
  session: string
  turn: string
  phase: 'context' | 'question' | 'userItem' | 'agentItem' | 'command' | 'output' | 'custom' | 'customOutput' | 'reply' | 'complete'
  agentId?: string
  agentPhase?: 'commentary' | 'final_answer'
  commentary?: string[]
  nestedIds?: string[]
  callIds: string[]
}

function record(value: unknown): Dict {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : {}
}

function singleText(content: unknown, type: string) {
  if (!Array.isArray(content) || content.length !== 1) return
  const block = record(content[0])
  if (block.type === type && typeof block.text === 'string' && block.text.trim()) return block.text
}

function contentHash(text: unknown) {
  return typeof text === 'string' && text.trim() && redact(text) === text ? hash(text) : undefined
}

// Codex rollout messages have no parent pointer. Require agreement with both
// item-completed events and the terminal event for one top-level exec turn.
export function codexTurns(
  db: DatabaseSync,
  options: ImportOptions,
  file: string,
  position: number,
  enqueue: (turn: CodexTurn) => void,
) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS import_codex_turns (file TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL) STRICT',
  )
  const saved = position
    ? db.prepare('SELECT data FROM import_codex_turns WHERE file=? AND position=?').get(file, position)
    : undefined
  let state: Progress | undefined = saved ? JSON.parse(String(saved.data)) : undefined

  function advance(
    line: Dict,
    meta: Dict | undefined,
    row: SourceRecord | undefined,
    accepted: string | undefined,
  ): Progress | undefined {
    const session = record(meta?.payload)
    const p = record(line.payload)
    const event = line.type === 'event_msg' ? p.type : undefined
    if (!state && event !== 'task_started') return
    if (
      session.source !== 'exec' ||
      session.thread_source !== 'user' ||
      session.cli_version !== '0.172.0-alpha.2' ||
      typeof session.id !== 'string' ||
      typeof session.cwd !== 'string' ||
      !record(session.git).branch ||
      session.forked_from_id ||
      session.parent_thread_id
    )
      return
    const scope = hash(options.root, session.id, session.cwd, record(session.git).branch)
    if (event === 'task_started') {
      const t = record(p.turn_attribution)
      if (
        typeof p.turn_id === 'string' &&
        p.turn_id &&
        p.root_turn_id === p.turn_id &&
        t.turn_id === p.turn_id &&
        t.root_turn_id === p.turn_id &&
        t.turn_trigger === 'exec' &&
        t.parent_turn_id === null &&
        t.initiating_agent_path === null &&
        allowed(options, session.cwd, session.id)
      )
        return { session: scope, turn: hash(p.turn_id), phase: 'context', callIds: [], commands: [] }
      return
    }
    if (!state || state.session !== scope || p.error != null) return
    const matches = typeof p.turn_id === 'string' && hash(p.turn_id) === state.turn
    // The pinned CLI may prepend a developer tool inventory without a turn
    // ID. It contributes no evidence and is only valid before turn_context.
    const inventory =
      state.phase === 'context' &&
      line.type === 'response_item' &&
      p.type === 'additional_tools' &&
      p.role === 'developer' &&
      typeof p.id === 'string' &&
      !!p.id &&
      Array.isArray(p.tools) &&
      p.internal_chat_message_metadata_passthrough === undefined
    if (
      (line.type === 'response_item' &&
        !inventory &&
        hash(record(p.internal_chat_message_metadata_passthrough).turn_id) !== state.turn) ||
      (p.turn_id != null && !matches) ||
      (p.root_turn_id != null && hash(p.root_turn_id) !== state.turn) ||
      (p.thread_id != null && p.thread_id !== session.id)
    )
      return
    if (
      inventory ||
      line.type === 'world_state' ||
      line.type === 'token_usage_record' ||
      event === 'token_count' ||
      event === 'thread_settings_applied'
    )
      return state
    if (
      row?.skip &&
      (row.role === 'developer' ||
        row.role === 'system' ||
        (state.phase === 'context' && row.role === 'user' && /^\s*<environment_context>/.test(row.text)))
    )
      return state
    if (
      line.type === 'turn_context' &&
      state.phase === 'context' &&
      matches &&
      p.root_turn_id === p.turn_id &&
      p.cwd === session.cwd
    )
      return { ...state, phase: 'question' }
    if (
      line.type === 'response_item' &&
      p.type === 'message' &&
      row &&
      accepted &&
      row.kind === 'text' &&
      row.cwd === session.cwd &&
      typeof p.id === 'string' &&
      p.id &&
      !row.skip
    ) {
      if (
        state.phase === 'question' &&
        row.role === 'user' &&
        singleText(p.content, 'input_text') === row.text
      ) {
        const userHash = contentHash(row.text)
        if (userHash) return { ...state, phase: 'userItem', user: accepted, userHash }
      }
      if (
        state.phase === 'reply' &&
        row.role === 'assistant' &&
        state.agentPhase === p.phase &&
        p.status === 'completed' &&
        hash(p.id) === state.agentId &&
        singleText(p.content, 'output_text') === row.text &&
        state.replyHash === contentHash(row.text)
      ) {
        if (state.agentPhase === 'commentary') {
          // A progress update can never be the terminal answer. Match it
          // exactly but keep its text out of the recovery record.
          return {
            ...state, phase: 'agentItem',
            commentary: [...(state.commentary ?? []), state.agentId!],
            agentId: undefined, agentPhase: undefined, replyHash: undefined,
          }
        }
        return { ...state, phase: 'complete', reply: accepted }
      }
    }
    // Keep only source identifiers and redacted content digests. Never turn
    // a recorded exit code into an independently verified check.
    if (
      line.type === 'response_item' &&
      accepted &&
      row &&
      !row.skip &&
      row.cwd === session.cwd &&
      typeof p.call_id === 'string' &&
      p.call_id &&
      typeof p.id === 'string' &&
      p.id
    ) {
      const call = hash(p.call_id)
      const commands = [...(state.commands ?? []), { id: accepted, digest: hash(redact(row.text)) }]
      if (
        state.phase === 'agentItem' &&
        ((p.type === 'function_call' && p.name === 'exec_command') ||
          (p.type === 'custom_tool_call' && p.name === 'exec' && typeof p.input === 'string' && p.input.trim())) &&
        p.status === 'completed' &&
        state.callIds.length < 8 &&
        !state.nestedIds?.includes(call) &&
        !state.callIds.includes(call)
      ) {
        return { ...state, commands, phase: p.type === 'custom_tool_call' ? 'custom' : 'command', callIds: [...state.callIds, call] }
      }
      if (state.callIds.at(-1) === call && (
        (state.phase === 'output' && p.type === 'function_call_output') ||
        (state.phase === 'customOutput' && p.type === 'custom_tool_call_output' &&
          Array.isArray(p.output) && p.output.length > 0 &&
          p.output.every((part) => record(part).type === 'input_text' && typeof record(part).text === 'string'))
      ))
        return { ...state, commands, phase: 'agentItem' }
    }
    if (event === 'item_completed' && matches && p.thread_id === session.id) {
      const item = record(p.item)
      if (typeof item.id !== 'string' || !item.id) return
      if (
        state.phase === 'userItem' &&
        item.type === 'UserMessage' &&
        state.userHash === contentHash(singleText(item.content, 'text'))
      )
        return { ...state, phase: 'agentItem' }
      if (
        state.phase === 'command' &&
        item.type === 'CommandExecution' &&
        hash(item.id) === state.callIds.at(-1) &&
        item.status === 'completed' &&
        item.exit_code === 0
      )
        return { ...state, phase: 'output' }
      // Code mode reports an inner shell event under its own ID. Require
      // the known successful event shape in the same thread and turn as a
      // guard. Only the matching outer call and output can supply citations.
      if (state.phase === 'custom' && item.type === 'CommandExecution' &&
        item.source === 'unified_exec_startup' && item.status === 'completed' && item.exit_code === 0 &&
        !state.callIds.includes(hash(item.id)) && !state.nestedIds?.includes(hash(item.id))) {
        return { ...state, phase: 'customOutput', nestedIds: [...(state.nestedIds ?? []), hash(item.id)] }
      }
      if (state.phase === 'agentItem' && item.type === 'AgentMessage') {
        if (item.phase !== undefined && item.phase !== 'commentary' && item.phase !== 'final_answer') return
        if (state.commentary?.includes(hash(item.id)) ||
            (item.phase === 'commentary' && (state.commentary?.length ?? 0) >= 8)) return
        const replyHash = contentHash(singleText(item.content, 'Text'))
        if (replyHash) return { ...state, phase: 'reply', agentId: hash(item.id), agentPhase: item.phase, replyHash }
      }
    }
    if (
      event === 'task_complete' &&
      state.phase === 'complete' &&
      matches &&
      p.root_turn_id === p.turn_id &&
      state.user &&
      state.userHash &&
      state.reply &&
      state.replyHash &&
      state.replyHash === contentHash(p.last_agent_message) &&
      allowed(options, session.cwd, session.id)
    ) {
      const { user, userHash, reply, replyHash } = state
      enqueue({
        conversation: hash('codex', options.profile, session.id),
        user,
        userHash,
        reply,
        replyHash,
        commands: state.commands ?? [],
      })
    }
    // Any other event breaks the proof. History ingestion remains independent.
    return
  }

  return {
    observe(
      line: Dict,
      meta: Dict | undefined,
      row: SourceRecord | undefined,
      accepted: string | undefined,
      permitted: boolean,
    ) {
      state = permitted ? advance(line, meta, row, accepted) : undefined
    },
    save(offset: number, blocked: boolean) {
      if (blocked) state = undefined
      if (state)
        db.prepare('INSERT OR REPLACE INTO import_codex_turns VALUES(?,?,?)').run(
          file,
          offset,
          JSON.stringify(state),
        )
      else db.prepare('DELETE FROM import_codex_turns WHERE file=?').run(file)
    },
  }
}
