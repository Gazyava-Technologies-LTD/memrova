import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  appendFileSync,
  mkdirSync,
  realpathSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import {
  importLegacy,
  previewLegacy,
  redact,
  scanLog,
  scanProfile,
  watchProfile,
  type HistoryMessage,
  type LogOptions,
} from '../packages/adapters/index.js'

let tmp: string, root: string, path: string, cache: DatabaseSync, log: LogOptions, messages: HistoryMessage[]
const timestamp = '2026-01-01T12:00:00Z'
const claude = (uuid: string, text: string, cwd = root) => ({
  type: 'user',
  sessionId: 'session',
  cwd,
  uuid,
  timestamp,
  message: { role: 'user', content: text },
})
const jsonl = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row) + '\n').join('')
const accept = (m: HistoryMessage) => {
  expect(cache.isTransaction).toBe(true)
  messages.push(m)
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-fixture-')))
  root = join(tmp, 'repo')
  mkdirSync(root)
  path = join(tmp, 'history.jsonl')
  cache = new DatabaseSync(':memory:')
  messages = []
  log = { path, source: 'claude-code', profile: 'synthetic', project: 'demo', root, importExisting: true }
})
afterEach(() => {
  cache.close()
  rmSync(tmp, { recursive: true, force: true })
  vi.useRealTimers()
})

describe('T02 history and T08 privacy', () => {
  it('does not rewrite an unchanged checkpoint and still notices same-size replacements', () => {
    writeFileSync(path, jsonl(claude('1', 'first')))
    expect(scanLog(cache, log, accept).added).toBe(1)
    const changes = () => cache.prepare('SELECT total_changes() AS n').get()!.n
    const before = changes()
    expect(scanLog(cache, log, accept)).toMatchObject({ read: 0, stopped: null })
    expect(changes()).toBe(before)
    writeFileSync(path, jsonl(claude('2', 'other')))
    expect(scanLog(cache, log, accept).added).toBe(1)
    expect(scanLog(cache, { ...log, rescan: true }, accept).known).toBe(1)
  })
  it('resumes complete lines only, detects truncation, prevents cursor advancement on sink failure', () => {
    const a = claude('1', 'Собрать отчёт')
    const b = { ...claude('2', 'second'), parentUuid: '1' }
    writeFileSync(path, jsonl(a) + JSON.stringify(b).slice(0, 13))
    cache.exec('CREATE TABLE outbox(body TEXT)')
    expect(() =>
      scanLog(cache, log, (m) => {
        cache.prepare('INSERT INTO outbox VALUES (?)').run(m.redacted_text)
        throw new Error('disk full')
      }),
    ).toThrow('disk full')
    for (const table of ['import_seen', 'import_offsets', 'outbox']) {
      expect(cache.prepare(`SELECT * FROM ${table}`).all()).toHaveLength(0)
    }
    expect(scanLog(cache, log, accept)).toMatchObject({ added: 1, stopped: 'partial_line' })
    appendFileSync(path, jsonl(b).slice(13))
    expect(scanLog(cache, log, accept)).toMatchObject({ added: 1, stopped: null })
    expect(messages[1].parent_id).toBe(messages[0].id)
    expect(scanLog(cache, log, accept).added).toBe(0)
    writeFileSync(path, jsonl(b, claude('3', 'third')))
    expect(scanLog(cache, log, accept)).toMatchObject({ known: 1, added: 1 })
    expect(messages.map((m) => m.redacted_text)).toEqual(['Собрать отчёт', 'second', 'third'])
    appendFileSync(path, jsonl({ type: 'new-secret-type', body: 'do not copy' }, a))
    expect(scanLog(cache, log, accept).stopped).toBe('unknown_format')
    expect(scanLog(cache, log, accept).stopped).toBe('unknown_format')
    expect(messages).toHaveLength(3)
  })
  it('keeps new-only consent, including a partial line, and permits explicit historical reimport', () => {
    const options = { ...log, importExisting: false }
    writeFileSync(path, jsonl(claude('1', 'old')) + JSON.stringify(claude('2', 'partial old')))
    expect(scanLog(cache, options, accept).added).toBe(0)
    appendFileSync(path, '\n' + jsonl(claude('3', 'new')))
    expect(scanLog(cache, options, accept)).toMatchObject({ added: 1, excluded: 1 })
    expect(messages.map((m) => m.redacted_text)).toEqual(['new'])
    expect(scanLog(cache, { ...log, rescan: true }, accept)).toMatchObject({ added: 2, known: 1 })
  })
  it('skips private intervals across rotation, including incomplete messages and legacy aliases', () => {
    writeFileSync(path, jsonl(claude('1', 'never')) + JSON.stringify(claude('2', 'still private')))
    scanLog(cache, { ...log, privateMode: true }, accept)
    appendFileSync(path, '\n' + jsonl(claude('3', 'new')))
    expect(scanLog(cache, log, accept)).toMatchObject({ added: 1, excluded: 1 })
    const renamed = path + '.copied'
    writeFileSync(renamed, readFileSync(path))
    expect(scanLog(cache, { ...log, path: renamed }, accept)).toMatchObject({
      added: 0,
      excluded: 2,
      known: 1,
    })
    expect(messages.map((m) => m.redacted_text)).toEqual(['new'])
  })
  it('enforces ignore rules, root containment, profile, conversation, project, pause and folder exclusions', () => {
    const blocked = join(root, 'private')
    mkdirSync(blocked)
    writeFileSync(join(root, '.memoryignore'), '# no private data\nprivate/\n')
    symlinkSync(tmp, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    writeFileSync(
      path,
      jsonl(claude('1', 'secret inside', blocked), claude('2', 'secret outside', join(root, 'escape'))),
    )
    expect(scanLog(cache, log, accept).excluded).toBe(2)
    for (const policy of [
      { excludedProjects: ['demo'] },
      { excludedConversations: ['session'] },
      { excludedDirectories: [root] },
      { excludedProfiles: ['synthetic'] },
      { paused: true },
    ]) {
      appendFileSync(path, jsonl(claude(JSON.stringify(policy), 'never')))
      expect(scanLog(cache, { ...log, ...policy }, accept).excluded).toBe(1)
    }
    expect(messages).toHaveLength(0)
  })
  it('filters metadata, tool output, sensitive text, attachments and context before any sink', () => {
    const marker = 'ONLY-SYNTHETIC-MARKER'
    const values = [
      'Authorization: Bearer ',
      'https://profile:',
      'https://example.test?auth=',
      'sk-',
      'ghp_',
      'OPENAI_API_KEY=',
      'curl --password ',
      '"password": "',
      '-----BEGIN PRIVATE KEY-----\n',
    ]
    for (const prefix of values) expect(redact(prefix + marker)).not.toContain(marker)
    const input = {
      ...claude('a', ''),
      gitBranch: 'token=' + marker,
      message: {
        model: 'sk-' + marker,
        content: [
          { type: 'tool_result', content: 'Authorization: Bearer ' + marker },
          { type: 'image', source: { data: marker } },
        ],
      },
    }
    writeFileSync(path, jsonl(input, claude('b', '<memrova-context id="x">' + marker)))
    const report = scanLog(cache, log, accept)
    expect(report).toMatchObject({ attachmentsSkipped: 1, added: 1, excluded: 1 })
    expect(messages[0]).toMatchObject({ role: 'tool', kind: 'tool_result' })
    expect(JSON.stringify({ report, messages })).not.toContain(marker)
  })
  it('reads legacy Codex JSONL and bounded Zstandard archives without event duplication', () => {
    log.source = 'codex'
    const meta = { type: 'session_meta', payload: { id: 's', cwd: root, git: { branch: 'export' } } }
    const user = {
      type: 'response_item',
      timestamp,
      payload: {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: 'export data' },
          { type: 'input_image', image_url: 'data:synthetic' },
        ],
      },
    }
    const turn = { type: 'turn_context', payload: { cwd: root, model: 'synthetic' } }
    const response = {
      type: 'response_item',
      timestamp,
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'JSONL' }] },
    }
    writeFileSync(path, jsonl(meta, turn, user, { type: 'event_msg', payload: { type: 'user_message' } }))
    expect(scanLog(cache, log, accept)).toMatchObject({ added: 1, attachmentsSkipped: 1 })
    appendFileSync(path, jsonl(response))
    expect(scanLog(cache, log, accept)).toMatchObject({ added: 1 })
    expect(messages[1]).toMatchObject({
      branch: 'export',
      model: 'synthetic',
      role: 'assistant',
      redacted_text: 'JSONL',
    })
    const archive = path + '.zst'
    writeFileSync(archive, zstdCompressSync(readFileSync(path)))
    expect(scanLog(cache, { ...log, path: archive }, accept)).toMatchObject({ known: 2, added: 0 })
    expect(messages).toHaveLength(2)
  })
  it('takes a read-only WAL snapshot, reconciles sources and roles, and deduplicates logs', async () => {
    const file = join(tmp, 'fixture.db')
    const legacy = new DatabaseSync(file)
    try {
      legacy.exec(`
        PRAGMA journal_mode=WAL;
        CREATE TABLE dialogs(source,id,title,cwd,model,started_at,updated_at);
        CREATE TABLE messages(id,source,dialog_id,key,seq,role,ts,text);
      `)
      const add = legacy.prepare('INSERT INTO dialogs VALUES (?, ?, ?, ?, ?, ?, ?)')
      add.run('claude', 'session', 'demo', root, 'model', timestamp, timestamp)
      add.run('codex', 'session', 'different project', tmp, 'model', timestamp, timestamp)
      const msg = legacy.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      msg.run(2, 'claude', 'session', 'a', 8, 'user', timestamp, 'first')
      msg.run(5, 'claude', 'session', 'b', 9, 'assistant', timestamp, 'second')
      msg.run(1, 'codex', 'session', 'a', 8, 'user', timestamp, 'other')
      const original = readFileSync(file)
      const wal = readFileSync(file + '-wal')
      const options = { ...log, path: file }
      await expect(importLegacy(cache, { ...options, importExisting: false }, accept)).rejects.toThrow(
        'consent',
      )
      expect(await previewLegacy(file)).toEqual([
        { source: 'claude-code', total: 2 },
        { source: 'codex', total: 1 },
      ])
      const result = await importLegacy(cache, options, accept)
      expect(result).toMatchObject({ read: 3, added: 2, excluded: 1, from: '2026-01-01T12:00:00.000Z' })
      expect(result.bySourceRole['codex:user'].excluded).toBe(1)
      expect(result.bySourceRole['claude-code:assistant'].added).toBe(1)
      expect(messages.map((m) => m.seq)).toEqual([8, 9])
      expect(await importLegacy(cache, options, accept)).toMatchObject({ added: 0, known: 2, excluded: 1 })
      writeFileSync(path, jsonl(claude('a', 'first')))
      expect(scanLog(cache, log, accept)).toMatchObject({ known: 1, added: 0 })
      expect(messages).toHaveLength(2)
      expect(readFileSync(file)).toEqual(original)
      expect(readFileSync(file + '-wal')).toEqual(wal)
      legacy.exec("UPDATE messages SET text='correction' WHERE id=2")
      expect(await importLegacy(cache, options, accept)).toMatchObject({ updated: 1, known: 1, added: 0 })
      expect(messages[2].id).toBe(messages[0].id)
    } finally {
      legacy.close()
    }
  })
  it('skips old profile files, handles new files and stops listening without a daemon restart', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T13:00:00Z'))
    const options = { ...log, path: tmp, importExisting: false }
    const sub = join(tmp, 'projects', 'fixture')
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(sub, 'first.jsonl'), jsonl(claude('a', 'old')))
    expect(scanProfile(cache, options, accept)).toMatchObject({ files: 1, excluded: 1 })
    const stop = watchProfile(cache, options, accept, () => {}, 500)
    try {
      writeFileSync(
        join(sub, 'second.jsonl'),
        jsonl(claude('b', 'old too'), { ...claude('c', 'new'), timestamp: '2026-01-01T13:00:01Z' }),
      )
      writeFileSync(join(sub, 'third.jsonl'), jsonl({ type: 'unsupported' }))
      vi.advanceTimersByTime(1500)
      expect(messages.map((m) => m.redacted_text)).toEqual(['new'])
    } finally {
      stop()
    }
    appendFileSync(
      join(sub, 'second.jsonl'),
      jsonl({ ...claude('d', 'later'), timestamp: '2026-01-01T13:00:02Z' }),
    )
    vi.advanceTimersByTime(1000)
    expect(messages).toHaveLength(1)
    expect(scanProfile(cache, options, accept)).toMatchObject({ files: 3, blocked: 1, added: 1 })
  })

  it('avoids reopening unchanged transcripts and notices replacements with the same size and mtime', () => {
    vi.useFakeTimers()
    const sub = join(tmp, 'projects', 'fixture')
    mkdirSync(sub, { recursive: true })
    const file = join(sub, 'current.jsonl')
    const replacement = join(sub, 'current.pending')
    const modified = new Date(timestamp)
    writeFileSync(file, jsonl(claude('1', 'first')))
    utimesSync(file, modified, modified)
    const reports = vi.fn()
    const stop = watchProfile(cache, { ...log, path: tmp }, accept, reports, 500)
    const prepare = vi.spyOn(cache, 'prepare')
    try {
      vi.advanceTimersByTime(1500)
      expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ files: 1, read: 0 }))
      expect(prepare.mock.calls.some(([sql]) => sql.includes('SELECT * FROM import_offsets'))).toBe(false)

      writeFileSync(replacement, jsonl(claude('2', 'later')))
      utimesSync(replacement, modified, modified)
      renameSync(replacement, file)
      vi.advanceTimersByTime(500)
      appendFileSync(file, jsonl(claude('3', 'appended')))
      vi.advanceTimersByTime(500)
      expect(messages.map((m) => m.redacted_text)).toEqual(['first', 'later', 'appended'])
    } finally {
      stop()
      prepare.mockRestore()
    }
  })
})

it('retains the private partial-line barrier across a failed multi-batch historical replay', () => {
  const historical = Array.from({ length: 130 }, (_, i) => claude(String(i), 'old'))
  const tail = JSON.stringify(claude('last', 'private tail'))
  writeFileSync(path, jsonl(...historical))
  expect(scanLog(cache, { ...log, importExisting: false }, accept).excluded).toBe(130)
  appendFileSync(path, tail)
  expect(scanLog(cache, { ...log, paused: true }, accept).stopped).toBe('partial_line')
  appendFileSync(path, '\n')
  let count = 0
  expect(() =>
    scanLog(cache, { ...log, rescan: true }, () => {
      if (++count === 129) throw Error('interrupted')
    }),
  ).toThrow('interrupted')
  const result = scanLog(cache, { ...log, rescan: true }, accept)
  expect(messages.map((m) => m.redacted_text)).not.toContain('private tail')
  expect(result).toMatchObject({ added: 2, known: 128, excluded: 1 })
})

it('imports Codex CLI 0.172.0-alpha.2 user turns and skips runtime instructions, state and usage records', () => {
  const meta = {
    type: 'session_meta',
    payload: { id: 's', cwd: root, git: { branch: 'main' }, cli_version: '0.172.0-alpha.2' },
  }
  const msg = (role: string, text: string) => ({
    type: 'response_item',
    timestamp,
    payload: {
      type: 'message',
      role,
      content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }],
    },
  })
  const rows = [
    meta,
    msg('developer', '<skills_instructions>DO_NOT_LOG</skills_instructions>'),
    msg('user', '<environment_context>DO_NOT_LOG</environment_context>'),
    { type: 'world_state', payload: { full: true, state: { private: 'DO_NOT_LOG' } } },
    { type: 'turn_context', payload: { cwd: root, model: 'fixture' } },
    msg('developer', 'Memrova (last pull)\n<memrova-context>DO_NOT_LOG</memrova-context>'),
    msg('user', 'продолжай'),
    msg('assistant', 'Ready'),
    { type: 'token_usage_record', payload: { data: 'DO_NOT_LOG' } },
  ]
  writeFileSync(path, jsonl(...rows))
  expect(scanLog(cache, { ...log, source: 'codex' }, accept)).toMatchObject({
    stopped: null,
    added: 2,
    excluded: 3,
  })
  expect(messages.map((x) => x.redacted_text)).toEqual(['продолжай', 'Ready'])
  expect(JSON.stringify(messages)).not.toContain('DO_NOT_LOG')
  appendFileSync(path, jsonl({ type: 'unrecognized_record', payload: {} }))
  expect(scanLog(cache, { ...log, source: 'codex' }, accept).stopped).toBe('unknown_format')
})

it.each(['claude-code', 'codex'] as const)(
  'suppresses %s timestamps across paused downtime and an unavailable profile on replay',
  (source) => {
    vi.useFakeTimers()
    const start = Date.parse('2026-01-01T13:00:00Z')
    vi.setSystemTime(start)
    const profile = join(tmp, 'missing')
    const options = { ...log, source, path: profile, importExisting: false }
    const watch = (paused: boolean) =>
      watchProfile(cache, { ...options, paused }, accept, () => {}, 500, true)
    const stop = watch(true)
    stop()
    const transcript = join(profile, source === 'codex' ? 'sessions' : 'projects')
    mkdirSync(transcript, { recursive: true })
    const file = join(transcript, 'delayed.jsonl')
    const stamp = (n: number) => new Date(start + n).toISOString()
    const record = (n: number, text: string) =>
      source === 'codex'
        ? {
            type: 'response_item',
            timestamp: stamp(n),
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
          }
        : { ...claude(String(n), text), timestamp: stamp(n) }
    writeFileSync(
      file,
      (source === 'codex' ? jsonl({ type: 'session_meta', payload: { id: 's', cwd: root } }) : '') +
        jsonl(record(5, 'missingprivate')),
    )
    vi.setSystemTime(start + 10)
    const resumed = watch(false)
    try {
      appendFileSync(file, jsonl(record(12, 'publicafter')))
      vi.advanceTimersByTime(600)
    } finally {
      resumed()
    }
    expect(messages.map((m) => m.redacted_text)).toEqual(['publicafter'])
    expect(
      scanLog(cache, { ...options, path: file, rescan: true, importExisting: true }, accept),
    ).toMatchObject({ added: 0, known: 1, excluded: 1 })
    expect(messages.map((m) => m.redacted_text)).toEqual(['publicafter'])
  },
)
