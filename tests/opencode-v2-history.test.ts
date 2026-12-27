import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { importExport, type ExportOptions, type HistoryMessage } from '../packages/adapters/index.js'

const created = Date.parse('2026-01-01T12:00:00Z')
const hidden = 'SYNTHETIC-PRIVATE-OPENCODE'
const conversation = 'ses_fixture'
let temp: string, db: DatabaseSync, options: ExportOptions, accepted: HistoryMessage[]

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'memrova-opencode-v2-'))
  const root = join(temp, 'project')
  mkdirSync(root)
  options = {
    root,
    path: join(temp, 'session.json'),
    source: 'opencode',
    profile: 'fixture',
    project: 'demo',
    importExisting: true,
  }
  db = new DatabaseSync(':memory:')
  accepted = []
})

afterEach(() => {
  db.close()
  rmSync(temp, { recursive: true, force: true })
})

const user = (id: string, text: string) => ({ id, type: 'user', text, time: { created } })
const textPart = (text: string) => ({ type: 'text', text })
const assistant = (id: string, ...content: unknown[]) => ({
  id,
  type: 'assistant',
  agent: 'build',
  model: { id: 'fixture', providerID: 'fixture' },
  content,
  time: { created: created + 3, completed: created + 4 },
})
const session = (...messages: unknown[]) => ({
  info: {
    id: conversation,
    projectID: 'global',
    title: 'Fixture',
    location: { directory: options.root },
    time: { created, updated: created + 5 },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  },
  messages,
})

function importFixture(input: unknown, override: Partial<ExportOptions> = {}) {
  const chosen = { ...options, ...override }
  writeFileSync(chosen.path, JSON.stringify(input))
  return importFile(chosen)
}

function importFile(input: ExportOptions) {
  return importExport(db, input, (message) => {
    expect(db.isTransaction).toBe(true)
    accepted.push(message)
  })
}

it('preserves ordered native identities, excludes non-chat data and redacts visible text across copies', () => {
  const prompt = {
    ...user('msg_prompt', `Password=${hidden}`),
    files: [{ type: 'file', mime: 'text/plain', data: hidden }],
    skills: [{ name: 'fixture', text: hidden }],
  }
  const input = session(
    prompt,
    { id: 'msg_automatic', type: 'synthetic', time: { created }, text: hidden },
    assistant(
      'msg_answer',
      textPart('First part'),
      { type: 'reasoning', text: hidden },
      { type: 'tool', state: { content: [textPart(hidden)] } },
      textPart('Second part'),
    ),
    { id: 'msg_compaction', type: 'compaction', time: { created }, summary: hidden },
    user('msg_injected', `<memrova-context>${hidden}</memrova-context>`),
  )
  const first = importFixture(input)
  expect(first).toMatchObject({ added: 2, excluded: 1, attachmentsSkipped: 1, stopped: null })
  expect(importFixture(input, { path: join(temp, 'copy.json') })).toMatchObject({ added: 0, known: 2 })
  expect(accepted.map((message) => message.redacted_text)).toEqual(['[REDACTED]', 'First part\nSecond part'])
  expect(accepted[1]).toMatchObject({
    conversation_id: accepted[0]!.conversation_id,
    source: 'opencode',
    origin_type: 'export',
    role: 'assistant',
    seq: 2,
    occurred_at: '2026-01-01T12:00:00.003Z',
    model: 'fixture',
    title: 'Fixture',
  })
  expect(accepted[1]!.parent_id).toBeUndefined()
  expect(JSON.stringify({ accepted, first })).not.toContain(hidden)
})

it('uses the active undo boundary and rejects a missing boundary without accepting any records', () => {
  const input = session(user('msg_prompt', 'Prompt'), assistant('msg_hidden', textPart(hidden)))
  const withRevert = (messageID: string) => ({ ...input, info: { ...input.info, revert: { messageID } } })
  expect(importFixture(withRevert('msg_missing'))).toMatchObject({ added: 0, stopped: 'unknown_format' })
  expect(importFixture(withRevert('msg_hidden'))).toMatchObject({ added: 1, stopped: null })
  expect(accepted.map((message) => message.redacted_text)).toEqual(['Prompt'])
})

it('enforces explicit local scope and remembers exclusions recorded in private mode', () => {
  const input = session(user('msg_prompt', hidden))
  const excluded = join(options.root, 'excluded')
  mkdirSync(excluded)
  writeFileSync(join(options.root, '.memoryignore'), 'excluded/\n')
  for (const directory of [temp, excluded]) {
    const outside = { ...input, info: { ...input.info, location: { directory } } }
    expect(importFixture(outside)).toMatchObject({ added: 0, excluded: 1, outsideProject: 1, stopped: null })
  }
  for (const field of [
    { location: { directory: options.root, workspaceID: 'wrk_fixture' } },
    { fork: { sessionID: 'ses_other', boundary: { type: 'through', messageID: 'msg_other' } } },
    { parentID: 'ses_other' },
  ]) {
    expect(importFixture({ ...input, info: { ...input.info, ...field } })).toMatchObject({
      added: 0,
      excluded: 1,
      stopped: null,
    })
  }
  const moved = session(...input.messages, {
    id: 'msg_move',
    type: 'location-switched',
    time: { created },
    previous: { directory: temp },
    location: { directory: options.root },
  })
  expect(importFixture(moved)).toMatchObject({ added: 0, excluded: 1, stopped: null })
  expect(importFixture(input, { privateMode: true })).toMatchObject({ added: 0, excluded: 1 })
  expect(importFixture(input)).toMatchObject({ added: 0, excluded: 1 })
  expect(accepted).toEqual([])
})

it('accepts a complete retry after truncation and fails closed before the first batch on unsupported records', () => {
  const prompt = user('msg_prompt', 'Prompt')
  const input = session(prompt, assistant('msg_answer', textPart('Answer')))
  const serialized = JSON.stringify(input)
  writeFileSync(options.path, serialized.slice(0, -4))
  expect(importFile(options)).toMatchObject({ added: 0, stopped: 'unknown_format' })

  const large = Array.from({ length: 130 }, (_, index) => user(`msg_${index}`, 'Earlier text'))
  const unfinished = { ...assistant('msg_answer', textPart(hidden)), time: { created } }
  for (const invalid of [
    session(...large, assistant('msg_answer', { type: 'unknown', text: hidden })),
    session(prompt, { ...prompt, text: hidden }),
    session(prompt, unfinished),
    { ...input, info: { ...input.info, location: { directory: '/[redacted:session-directory:fixture]' } } },
  ]) {
    expect(importFixture(invalid)).toMatchObject({ added: 0, stopped: 'unknown_format', errors: 1 })
  }
  expect(accepted).toEqual([])
  expect(importFixture(input)).toMatchObject({ added: 2, stopped: null })
})
