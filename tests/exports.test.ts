import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { importExport, type ExportOptions, type HistoryMessage } from '../packages/adapters/index.js'

let temp: string, db: DatabaseSync, options: ExportOptions, messages: HistoryMessage[]
const timestamp = '2026-01-01T12:00:00Z'
const marker = 'SYNTHETIC-PASSWORD-MARKER'
const row = (message_id: string, text: string, fields: Record<string, unknown> = {}) => ({
  version: 1,
  conversation_id: 'generic-conversation',
  message_id,
  role: 'user',
  timestamp,
  text,
  ...fields,
})
const jsonl = (...items: unknown[]) => items.map((item) => JSON.stringify(item)).join('\n')
const accept = (message: HistoryMessage) => {
  expect(db.isTransaction).toBe(true)
  messages.push(message)
}

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'memrova-export-'))
  const root = join(temp, 'project')
  mkdirSync(root)
  options = {
    root,
    path: join(temp, 'fixture.json'),
    source: 'generic',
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

describe('explicit history exports', () => {
  it('requires consent and an existing project directory before reading the export', () => {
    expect(() => importExport(db, { ...options, importExisting: false }, accept)).toThrow('consent')
    expect(() => importExport(db, { ...options, root: options.path }, accept)).toThrow('project directory')
    expect(() => importExport(db, { ...options, path: temp }, accept)).toThrow('Cannot read export file')
    expect(messages).toEqual([])
  })

  it('redacts generic rows, preserves native identity across copies and stops on an unknown record', () => {
    const first = row('one', `Password=${marker}`)
    const body = jsonl(first, row('two', 'reply', { role: 'assistant', parent_id: 'one' }))
    writeFileSync(options.path, body)
    expect(importExport(db, options, accept)).toMatchObject({
      added: 2,
      stopped: null,
    })
    expect(messages[0]).toMatchObject({
      source: 'generic',
      origin_type: 'export',
      redacted_text: '[REDACTED]',
    })
    expect(messages[1].parent_id).toBe(messages[0].id)
    expect(readFileSync(options.path, 'utf8')).toBe(body)
    const copy = join(temp, 'copy.jsonl')
    writeFileSync(copy, jsonl(row('one', 'corrected'), { version: 2, body: marker }, row('three', 'later')))
    const result = importExport(db, { ...options, path: copy }, accept)
    expect(result).toMatchObject({
      updated: 1,
      errors: 1,
      stopped: 'unknown_format',
    })
    expect(messages).toHaveLength(3)
    expect(messages[2].id).toBe(messages[0].id)
    expect(JSON.stringify({ result, messages })).not.toContain(marker)
  })

  it('isolates private paths, projects and conversations, and preserves private-mode exclusions', () => {
    const blocked = join(options.root, 'private')
    mkdirSync(blocked)
    writeFileSync(join(options.root, '.memoryignore'), 'private/\n')
    writeFileSync(
      options.path,
      jsonl(row('one', marker, { cwd: blocked }), row('two', marker, { cwd: temp })),
    )
    expect(importExport(db, options, accept)).toMatchObject({
      excluded: 2,
      outsideProject: 2,
    })
    writeFileSync(options.path, jsonl(row('three', marker)))
    expect(importExport(db, { ...options, excludedProjects: ['demo'] }, accept).excluded).toBe(1)
    expect(
      importExport(db, { ...options, excludedConversations: ['generic-conversation'] }, accept).excluded,
    ).toBe(1)
    expect(importExport(db, { ...options, privateMode: true }, accept).excluded).toBe(1)
    const copy = join(temp, 'copy.jsonl')
    writeFileSync(copy, readFileSync(options.path))
    expect(importExport(db, { ...options, path: copy }, accept)).toMatchObject({
      added: 0,
      excluded: 1,
    })
    expect(messages).toEqual([])
  })

  it('stops at the JSONL line limit before parsing the oversized record', () => {
    writeFileSync(options.path, `${jsonl(row('one', 'First'))}\n${'x'.repeat(4 * 1024 * 1024 + 1)}`)
    expect(importExport(db, options, accept)).toMatchObject({ added: 1, errors: 1, stopped: 'line_limit' })
    expect(messages).toHaveLength(1)
  })

  it('imports only the current ChatGPT branch and skips hidden messages and attachments', () => {
    const node = (parent: string, role: string, parts: unknown[], metadata = {}) => ({
      parent,
      message: {
        author: { role },
        content: { content_type: 'multimodal_text', parts },
        create_time: 1767268800,
        metadata,
      },
    })
    const content = [
      {
        id: 'chatgpt-conversation',
        title: 'Synthetic ChatGPT',
        current_node: 'active',
        mapping: {
          start: { parent: null, message: null },
          prompt: node('start', 'user', ['Question', { asset_pointer: marker }]),
          old: node('prompt', 'assistant', [marker]),
          hidden: node('prompt', 'assistant', [marker], {
            is_visually_hidden_from_conversation: true,
          }),
          active: node('hidden', 'assistant', ['Current answer'], {
            model_slug: 'synthetic',
          }),
        },
      },
    ]
    writeFileSync(options.path, JSON.stringify(content))
    const args = { ...options, source: 'chatgpt-web' as const }
    expect(
      importExport(db, { ...args, excludedConversations: ['chatgpt-conversation'] }, accept),
    ).toMatchObject({
      added: 0,
      excluded: 2,
    })
    expect(importExport(db, args, accept)).toMatchObject({
      added: 2,
      attachmentsSkipped: 1,
    })
    expect(importExport(db, args, accept)).toMatchObject({
      known: 2,
      added: 0,
    })
    expect(messages.map((message) => message.redacted_text)).toEqual(['Question', 'Current answer'])
    expect(messages[1]).toMatchObject({
      parent_id: messages[0].id,
      source: 'chatgpt-web',
      model: 'synthetic',
      occurred_at: '2026-01-01T12:00:00.000Z',
    })
    content[0].mapping.active.parent = 'active'
    writeFileSync(options.path, JSON.stringify(content))
    expect(importExport(db, args, accept)).toMatchObject({
      added: 0,
      stopped: 'unknown_format',
    })
  })

  it('imports Claude Web text blocks and leaves attachment, thinking and tool data outside the sink', () => {
    const input = [
      {
        uuid: 'claude-conversation',
        name: 'Synthetic Claude',
        chat_messages: [
          {
            uuid: 'one',
            sender: 'human',
            created_at: timestamp,
            text: 'Question',
            files: [{ name: marker }],
          },
          {
            uuid: 'two',
            sender: 'assistant',
            created_at: timestamp,
            text: marker,
            content: [
              { type: 'thinking', thinking: marker },
              { type: 'tool_use', input: marker },
              { type: 'text', text: 'Answer' },
            ],
          },
          {
            uuid: 'three',
            sender: 'assistant',
            created_at: timestamp,
            content: [{ type: 'text', text: '' }],
          },
        ],
      },
    ]
    writeFileSync(options.path, JSON.stringify(input))
    const args = { ...options, source: 'claude-web' as const }
    const result = importExport(db, args, accept)
    expect(result).toMatchObject({ added: 2, attachmentsSkipped: 3 })
    expect(messages.map((message) => message.redacted_text)).toEqual(['Question', 'Answer'])
    expect(messages[0]).toMatchObject({ source: 'claude-web', role: 'user' })
    expect(JSON.stringify({ result, messages })).not.toContain(marker)
  })

  it('rolls back the ledger and sink writes together when the sink fails', () => {
    writeFileSync(options.path, jsonl(row('one', 'First'), row('two', 'Second')))
    db.exec('CREATE TABLE outbox (id TEXT)')
    expect(() =>
      importExport(db, options, (message) => {
        db.prepare('INSERT INTO outbox VALUES (?)').run(message.id)
        if (message.redacted_text === 'Second') throw new Error('injected failure')
      }),
    ).toThrow('injected failure')
    expect(db.prepare('SELECT * FROM outbox').all()).toEqual([])
    expect(db.prepare('SELECT * FROM import_seen').all()).toEqual([])
    expect(importExport(db, options, accept).added).toBe(2)
  })
})
