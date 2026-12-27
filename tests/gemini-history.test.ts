import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { importExport, type ExportOptions, type HistoryMessage } from '../packages/adapters/index.js'

let temp: string, db: DatabaseSync, options: ExportOptions, messages: HistoryMessage[]
const marker = 'SYNTHETIC-CLOSED-GEMINI-MARKER'
const timestamp = '2026-01-01T12:00:00Z'
const hash = (root: string) => createHash('sha256').update(root).digest('hex')
const header = () => ({
  sessionId: 'fixture',
  projectHash: hash(options.root),
  startTime: timestamp,
  kind: 'main',
})
const message = (id: string, content: unknown, type = 'user') => ({ id, type, content, timestamp })
const jsonl = (...records: unknown[]) => records.map((record) => `${JSON.stringify(record)}\n`).join('')

const load = (data: string, override: Partial<ExportOptions> = {}) => {
  const args = { ...options, ...override }
  writeFileSync(args.path, data)
  return importExport(db, args, (record) => {
    expect(db.isTransaction).toBe(true)
    messages.push(record)
  })
}

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'memrova-gemini-'))
  const root = join(temp, 'project')
  mkdirSync(root)
  options = {
    path: join(temp, 'session.jsonl'),
    root,
    source: 'gemini-cli',
    profile: 'fixture',
    project: 'demo',
    importExisting: true,
  }
  db = new DatabaseSync(':memory:')
  messages = []
})

afterEach(() => {
  db.close()
  rmSync(temp, { recursive: true, force: true })
})

it('replays Gemini JSONL rewinds, patches and active ordering before adding any messages', () => {
  const body = jsonl(
    header(),
    message('first', 'Prompt'),
    message('rewound', marker),
    { $rewindTo: 'rewound' },
    message('second', marker, 'gemini'),
    message('removed', marker),
    message('third', 'Follow-up'),
    {
      $patch: {
        updates: [{ id: 'second', content: [{ text: 'Patched reply' }] }],
        removeIds: ['removed'],
        orderIds: ['second'],
      },
    },
    { $set: { sessionId: 'fixture', lastUpdated: timestamp, summary: marker } },
  )
  expect(load(body + '{"$rewindTo":"first')).toMatchObject({ added: 0, stopped: 'partial_line' })
  expect(load(body)).toMatchObject({ added: 3, stopped: null })
  expect(load(body, { path: join(temp, 'copy.jsonl') })).toMatchObject({ added: 0, known: 3 })
  expect(messages.map((row) => row.redacted_text)).toEqual(['Prompt', 'Follow-up', 'Patched reply'])
  expect(messages[2]).toMatchObject({
    role: 'assistant',
    seq: 2,
    source: 'gemini-cli',
    origin_type: 'export',
    occurred_at: '2026-01-01T12:00:00.000Z',
  })
})

it('excludes opaque parts, internal context, tool data and superseded display text', () => {
  const result = load(
    jsonl(
      header(),
      { ...message('one', marker), displayContent: 'Password=' + marker },
      message(
        'answer',
        [
          { thought: true, text: marker },
          { text: 'Visible reply' },
          { inlineData: { data: marker } },
          { functionResponse: { response: { data: marker } } },
          { fileData: { fileUri: marker } },
        ],
        'gemini',
      ),
      message('file', [
        { text: 'Review the file' },
        { text: '\nContent from @private.txt:\n' },
        { text: marker },
      ]),
      message('context', [{ text: '<hook_context>' + marker + '</hook_context>' }]),
      message('snapshot', [{ text: '<state_snapshot>' + marker + '</state_snapshot>' }]),
      message('intent', [{ text: '<intent_summary>' + marker + '</intent_summary>' }]),
      message('info', marker, 'info'),
      { ...message('edited', marker), displayContent: marker },
      { $patch: { id: 'edited', content: 'Final text' } },
    ),
  )
  expect(result).toMatchObject({ added: 4, excluded: 3, attachmentsSkipped: 3 })
  expect(messages.map((row) => row.redacted_text)).toEqual([
    '[REDACTED]',
    'Visible reply',
    'Review the file',
    'Final text',
  ])
  expect(JSON.stringify({ result, messages })).not.toContain(marker)
})

it('imports legacy JSON with the same identity and enforces project, session and directory exclusions', () => {
  const first = message('first', 'Visible prompt')
  const second = message('second', marker)
  const path = join(temp, 'session.json')
  const root = options.root
  const deniedDir = join(root, 'private')
  mkdirSync(deniedDir)
  writeFileSync(join(root, '.memoryignore'), 'private/\n')
  expect(load(JSON.stringify({ ...header(), messages: [first] }), { path })).toMatchObject({ added: 1 })
  expect(load(jsonl(header(), first))).toMatchObject({ added: 0, known: 1 })
  const scopeCases = [
    jsonl({ ...header(), projectHash: hash(temp) }, second),
    jsonl({ ...header(), directories: [temp] }, second),
    jsonl(header(), { $set: { directories: [deniedDir] } }, { $set: { directories: [] } }, second),
  ]
  for (const body of scopeCases) expect(load(body)).toMatchObject({ outsideProject: 1, added: 0 })
  expect(load(jsonl({ ...header(), kind: 'subagent' }, second))).toMatchObject({ excluded: 1, added: 0 })
  const replay = jsonl(header(), second)
  expect(load(replay, { excludedConversations: ['fixture'] })).toMatchObject({ excluded: 1, added: 0 })
  expect(load(replay, { privateMode: true })).toMatchObject({ excluded: 1, added: 0 })
  expect(load(replay)).toMatchObject({ excluded: 1, added: 0 })
  expect(messages.map((row) => row.redacted_text)).toEqual(['Visible prompt'])
})

it('fails closed on unknown Gemini operations even after a visible message', () => {
  const first = message('one', 'Visible after retry')
  for (const unknown of [
    { $reset: marker },
    { $set: { sessionId: 'other' } },
    { $set: { projectHash: hash(temp) } },
    { $patch: { updates: [{ id: 'one', unknown: marker }] } },
    message('other', marker, 'system'),
  ]) {
    expect(load(jsonl(header(), first, unknown))).toMatchObject({
      added: 0,
      stopped: 'unknown_format',
      errors: 1,
    })
  }
  expect(load(jsonl(header(), first))).toMatchObject({ added: 1, stopped: null })
  expect(messages.map((row) => row.redacted_text)).toEqual(['Visible after retry'])
})

it('recovers the original headless prompt without recording injected or echoed hook context', () => {
  const prefix =
    '<hook_context>Memrova (local only)\n&lt;memrova-context id="synthetic"&gt;' +
    marker +
    '&lt;/memrova-context&gt;</hook_context>'
  const result = load(
    jsonl(
      header(),
      message('one', [{ text: prefix + '\n\nOriginal user question' }]),
      message('two', [{ text: prefix + '\n\nHidden echo' }], 'gemini'),
      message('three', prefix),
      message('four', '<hook_context>' + marker + '\n\nBroken boundary'),
      message('five', '&lt;memrova-context id="echo"&gt;' + marker + '&lt;/memrova-context&gt;', 'gemini'),
    ),
  )
  expect(result.added).toBe(1)
  expect(messages[0]?.redacted_text).toBe('Original user question')
  expect(JSON.stringify(messages)).not.toContain(marker)
})
