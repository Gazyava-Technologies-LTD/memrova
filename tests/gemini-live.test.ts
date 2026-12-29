import { createHash } from 'node:crypto'
import {
  appendFileSync,
  linkSync,
  mkdirSync,
  realpathSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sink } from '../apps/daemon/cache.js'
import { importExport } from '../packages/adapters/exports.js'
import { scanGeminiProfile, watchGeminiProfile } from '../packages/adapters/gemini-live.js'
import type { Accept, ImportOptions } from '../packages/adapters/shared.js'
import { searchMessages } from '../packages/database/messages.js'
import { enqueueMessage, initializeCache } from '../packages/sync/index.js'

const start = Date.parse('2026-04-04T10:00:00Z')
const stream = 'project:demo'
const nativeRoot = (root: string) => (process.platform === 'win32' ? root.toLowerCase() : root)
const hash = (root: string) => createHash('sha256').update(root).digest('hex')
const line = (record: unknown) => JSON.stringify(record) + '\n'
const jsonl = (...records: unknown[]) => records.map(line).join('')

let temp: string, db: DatabaseSync, options: ImportOptions, chats: string, transcript: string
const header = (sessionId = '12345678-fixture', root = options.root) => ({
  sessionId,
  projectHash: hash(root),
  startTime: new Date(start).toISOString(),
  kind: 'main',
})
const message = (id: string, content: unknown, type = 'user') => ({
  id,
  type,
  content,
  timestamp: new Date(Date.now()).toISOString(),
})
const accept: Accept = (row) => {
  expect(db.isTransaction).toBe(true)
  return enqueueMessage(db, stream, row)
}
const scan = (override: Partial<ImportOptions> = {}) =>
  scanGeminiProfile(db, { ...options, ...override }, accept)
const history = (path: string) =>
  importExport(db, { ...options, path, source: 'gemini-cli', importExisting: true }, accept)
const queued = () =>
  db
    .prepare('SELECT operation FROM outbox ORDER BY rowid')
    .all()
    .map(({ operation }) => JSON.parse(String(operation)))
const find = (query: string) => searchMessages(db, query, 20, stream)
const next = () => vi.setSystemTime(Date.now() + 10)

function reopen() {
  db.close()
  db = new DatabaseSync(join(temp, 'cache.db'))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(start)
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-gemini-live-')))
  options = { path: join(temp, '.gemini'), root: join(temp, 'project'), project: 'demo', profile: 'fixture' }
  chats = join(options.path, 'tmp', 'project', 'chats')
  transcript = join(chats, 'session-2026-04-04T10-00-12345678.jsonl')
  mkdirSync(chats, { recursive: true })
  mkdirSync(options.root)
  writeFileSync(
    join(options.path, 'projects.json'),
    JSON.stringify({ projects: { [nativeRoot(options.root)]: 'project' } }),
  )
  writeFileSync(join(chats, '..', '.project_root'), nativeRoot(options.root))
  db = new DatabaseSync(join(temp, 'cache.db'))
  initializeCache(db)
})

afterEach(() => {
  vi.useRealTimers()
  db.close()
  rmSync(temp, { recursive: true, force: true })
})

it('keeps already present future-dated records out of the live stream across restarts', () => {
  const existing = {
    ...message('existing', 'clockskewrecord'),
    timestamp: new Date(start + 1000).toISOString(),
  }
  writeFileSync(transcript, jsonl(header(), existing))
  expect(scan().added).toBe(0)
  reopen()
  vi.setSystemTime(start + 2000)
  appendFileSync(transcript, line(message('new', 'afteractivation')))
  expect(scan().added).toBe(1)
  expect(find('clockskewrecord')).toHaveLength(0)
  expect(find('afteractivation')).toHaveLength(1)
  expect(history(transcript).added).toBe(1)
})

it('skips first-activation and copied history, then uses the same durable identity as export', () => {
  const old = message('old', 'previousfixture')
  writeFileSync(transcript, jsonl(header(), old))
  expect(scan({ importExisting: true })).toMatchObject({ files: 1, added: 0, excluded: 1 })
  const copied = join(chats, 'session-copied.jsonl')
  writeFileSync(copied, jsonl(header('other-session'), old))
  next()
  const user = message('one', 'publicprompt')
  const assistant = message('two', [{ text: 'publicanswer' }], 'gemini')
  appendFileSync(transcript, jsonl(user, assistant))
  expect(scan()).toMatchObject({ files: 2, added: 2, excluded: 2 })
  reopen()
  expect(scan()).toMatchObject({ files: 2, added: 0, known: 2 })
  expect(find('previousfixture')).toEqual([])
  expect(find('publicanswer')).toHaveLength(1)
  expect(queued().map((entry) => entry.payload.origin_type)).toEqual(['log', 'log'])
  const legacy = join(temp, 'explicit.json')
  writeFileSync(legacy, JSON.stringify({ ...header(), messages: [user, assistant] }))
  expect(history(legacy)).toMatchObject({ added: 0, known: 2 })
  expect(queued()).toHaveLength(2)
})

it.each([false, true])(
  'resumes the current live text even if an export already has it (Local Only %s)',
  (local) => {
    const record = sink(db, stream, local)
    const collect = () => scanGeminiProfile(db, options, record)
    expect(collect().added).toBe(0)
    next()
    const original = 'Originalfixture'
    const revised = 'Revisedfixture'
    const user = message('one', original)
    writeFileSync(transcript, jsonl(header(), user))
    expect(collect().added).toBe(1)
    expect(
      importExport(db, { ...options, path: transcript, source: 'gemini-cli', importExisting: true }, record),
    ).toMatchObject({ added: 0, known: 1 })

    appendFileSync(transcript, line({ $patch: { id: 'one', content: revised } }))
    expect(collect().updated).toBe(1)
    expect(find(revised)).toHaveLength(1)
    appendFileSync(transcript, line({ $patch: { id: 'one', content: original } }))
    expect(collect().updated).toBe(1)
    expect(collect()).toMatchObject({ known: 1, updated: 0 })
    expect(find(revised)).toHaveLength(0)
    expect(find(original)).toHaveLength(1)
    expect(queued()).toHaveLength(local ? 0 : 3)
  },
)

it('keeps new live text when an older snapshot is first imported', () => {
  expect(scan().added).toBe(0)
  next()
  const old = message('one', 'Olderfixture')
  const copy = join(temp, 'old.jsonl')
  writeFileSync(copy, jsonl(header(), old))
  writeFileSync(transcript, jsonl(header(), { ...old, content: 'Newerfixture' }))
  expect(scan().added).toBe(1)
  expect(history(copy)).toMatchObject({ excluded: 1, updated: 0 })
  expect(find('Olderfixture')).toHaveLength(0)
  expect(find('Newerfixture')).toHaveLength(1)
  expect(queued()).toHaveLength(1)
})

it('keeps the event loop responsive during transcript replay and committed batches', async () => {
  expect(scan().added).toBe(0)
  next()
  const count = 300
  const messages = Array.from({ length: count }, (_, index) => message('row-' + index, 'visiblefixture'))
  const draft = message('draft', 'discardedfixture')
  writeFileSync(transcript, jsonl(header(), ...messages, draft, { $rewindTo: draft.id }))

  const reports: unknown[] = []
  const initial = Promise.withResolvers<{ accepted: number; inTransaction: boolean }>()
  const complete = Promise.withResolvers<void>()
  let accepted = 0
  const stop = watchGeminiProfile(
    db,
    options,
    (row) => {
      if (accepted++ === 0)
        setImmediate(() => initial.resolve({ accepted, inTransaction: db.isOpen && db.isTransaction }))
      return accept(row)
    },
    (result) => {
      reports.push(result)
      if ('added' in result && result.added === count) complete.resolve()
    },
  )
  try {
    expect(reports).toEqual([{ scanning: true }])
    expect(accepted).toBe(0)
    const intermediate = await initial.promise
    expect(intermediate.accepted).toBeGreaterThan(0)
    expect(intermediate.accepted).toBeLessThan(count)
    expect(intermediate.inTransaction).toBe(false)
    await complete.promise
    expect(queued()).toHaveLength(count)
    expect(find('discardedfixture')).toHaveLength(0)
    expect(reports.at(-1)).toMatchObject({ added: count, failed: 0, blocked: 0 })
  } finally {
    stop()
  }
})

it('keeps completed batches, rolls back a failed batch and retries without duplicate revisions', () => {
  expect(scan().added).toBe(0)
  next()
  const count = 150
  const messages = Array.from({ length: count }, (_, index) => message('row-' + index, 'visiblefixture'))
  writeFileSync(transcript, jsonl(header(), ...messages))
  let attempts = 0
  const result = scanGeminiProfile(db, options, (row) => {
    const accepted = accept(row)
    if (++attempts === 80) throw new Error('Synthetic cache write failure')
    return accepted
  })
  expect(result).toMatchObject({ added: 64, failed: 1 })
  expect(queued()).toHaveLength(64)
  expect(scan()).toMatchObject({ added: count - 64, known: 64, updated: 0, failed: 0 })
  expect(queued()).toHaveLength(count)
})

it('reuses the SQLite statements on the Local Only collection path', () => {
  expect(scan().added).toBe(0)
  next()
  const count = 70
  const messages = Array.from({ length: count }, (_, index) => message('row-' + index, 'visiblefixture'))
  writeFileSync(transcript, jsonl(header(), ...messages))
  const prepare = vi.spyOn(db, 'prepare')
  const record = sink(db, stream, true)
  try {
    expect(scanGeminiProfile(db, options, record).added).toBe(count)
    for (const statement of [
      'SELECT revision FROM sync_heads',
      'INSERT INTO sync_revisions',
      'INSERT INTO messages',
    ]) {
      expect(prepare.mock.calls.filter(([sql]) => sql.includes(statement))).toHaveLength(1)
    }
    expect(db.prepare('SELECT count(*) n FROM sync_revisions').get()?.n).toBe(count)
    expect(queued()).toEqual([])
  } finally {
    prepare.mockRestore()
  }
})

it.each(['privateMode', 'paused'] as const)(
  'keeps %s private after an unreadable interval, restart, and explicit import',
  (mode) => {
    expect(scan().added).toBe(0)
    next()
    const publicBefore = message('before', 'publicbefore')
    writeFileSync(transcript, jsonl(header(), publicBefore))
    expect(scan().added).toBe(1)

    next()
    const detached = join(temp, 'temporarily-missing-profile')
    renameSync(options.path, detached)
    expect(scan({ [mode]: true })).toMatchObject({ added: 0, files: 0 })
    const copy = join(temp, 'explicit-during-private.json')
    const hidden = message('hidden', 'privateappendmarker')
    const oldPrivatePatch = { $patch: { id: 'before', content: 'privatecorrectionmarker' } }
    writeFileSync(copy, JSON.stringify({ ...header(), messages: [publicBefore, hidden] }))
    expect(history(copy)).toMatchObject({ added: 0, known: 0, excluded: 2 })
    const fragment = line(hidden)
    const split = fragment.length - 4
    const partial = join(detached, 'tmp', 'project', 'chats', 'session-new.jsonl')
    writeFileSync(partial, jsonl(header(), publicBefore, oldPrivatePatch) + fragment.slice(0, split))

    reopen()
    next()
    expect(scan()).toMatchObject({ added: 0, failed: 1 })
    renameSync(detached, options.path)
    expect(scan()).toMatchObject({ added: 0, partial: 1, stopped: 'partial_line' })
    next()
    const publicAfter = message('after', 'publicafter')
    const resumed = join(chats, 'session-new.jsonl')
    appendFileSync(resumed, fragment.slice(split) + line(publicAfter))
    expect(scan()).toMatchObject({ added: 1, updated: 0 })
    expect(history(resumed)).toMatchObject({ added: 0, updated: 0, known: 1, excluded: 2 })
    expect(history(copy)).toMatchObject({ added: 0, known: 1, excluded: 1 })
    expect(find('publicbefore')).toHaveLength(1)
    expect(find('publicafter')).toHaveLength(1)
    expect(find('privateappendmarker')).toEqual([])
    expect(find('privatecorrectionmarker')).toEqual([])
    expect(queued()).toHaveLength(2)
    expect(JSON.stringify(queued())).not.toMatch(/privateappendmarker|privatecorrectionmarker/)
  },
)

it('retries incomplete files, rejects unknown operations, and commits only visible replayed rows', () => {
  expect(scan().added).toBe(0)
  next()
  const user = message('one', 'recoveredprompt')
  const removed = message('removed', 'rewoundmarker', 'gemini')
  const malformed = join(chats, 'session-malformed.jsonl')
  const answer = message(
    'two',
    [{ text: 'recoveredanswer' }, { thought: true, text: 'thoughtmarker' }],
    'gemini',
  )
  writeFileSync(transcript, jsonl(header(), user, removed) + '{"$rewindTo":"removed"')
  writeFileSync(malformed, jsonl(header('malformed'), user, { $unknown: 'unknownmarker' }))
  expect(scan()).toMatchObject({ partial: 1, blocked: 1, added: 0 })
  expect(queued()).toEqual([])
  appendFileSync(transcript, '}\n' + line(answer))
  expect(scan()).toMatchObject({ partial: 0, blocked: 1, added: 2 })
  expect(find('recoveredanswer')).toHaveLength(1)
  expect(find('rewoundmarker')).toEqual([])
  expect(find('thoughtmarker')).toEqual([])
  expect(find('unknownmarker')).toEqual([])
  expect(JSON.stringify(queued())).not.toMatch(/rewoundmarker|thoughtmarker|unknownmarker/)
})

it('keeps the approved root and private state when the project path is replaced with a link', () => {
  expect(scan({ privateMode: true }).added).toBe(0)
  next()
  const privateFile = join(temp, 'private.json')
  writeFileSync(
    privateFile,
    JSON.stringify({
      ...header(),
      messages: [message('one', 'movedrootprivate')],
    }),
  )
  const original = join(temp, 'original')
  const other = join(temp, 'foreign')
  renameSync(options.root, original)
  mkdirSync(other)
  symlinkSync(other, options.root, process.platform === 'win32' ? 'junction' : 'dir')
  const registry = join(options.path, 'projects.json')
  writeFileSync(registry, JSON.stringify({ projects: { [nativeRoot(other)]: 'project' } }))
  writeFileSync(join(chats, '..', '.project_root'), nativeRoot(other))
  expect(scan()).toMatchObject({ added: 0, failed: 1 })
  next()
  writeFileSync(transcript, jsonl(header('outside', other), message('two', 'movedrootforeign')))
  expect(scan()).toMatchObject({ added: 0, failed: 1 })
  expect(history(privateFile)).toMatchObject({ added: 0, excluded: 1 })
  expect(find('movedrootprivate')).toEqual([])
  expect(find('movedrootforeign')).toEqual([])
  expect(queued()).toHaveLength(0)
})

it('limits collection to the approved project and rejects links, oversize files and denied directories', () => {
  expect(scan().added).toBe(0)
  next()
  const other = join(temp, 'unapproved')
  const denied = join(options.root, 'excluded')
  mkdirSync(other)
  mkdirSync(denied)
  mkdirSync(join(chats, 'nested'))
  writeFileSync(join(options.root, '.memoryignore'), 'excluded/\n')
  const sentinel = message('sample', 'projectscopecanary')
  writeFileSync(join(chats, 'nested', 'session-subagent.jsonl'), jsonl(header('nested'), sentinel))
  writeFileSync(join(chats, 'session-foreign.jsonl'), jsonl(header('other', other), sentinel))
  writeFileSync(
    join(chats, 'session-denied.jsonl'),
    jsonl(header('denied'), { $set: { directories: [denied] } }, sentinel),
  )
  const context = (directories?: string[]) =>
    '<session_context>\nThis is the Gemini CLI. We are setting up the context for our chat.\n' +
    (directories
      ? '- **Workspace Directories:**\n' +
        directories.map((dir) => '  - ' + dir).join('\n') +
        '\n- **Directory Structure:**\n'
      : '') +
    '</session_context>'
  writeFileSync(
    join(chats, 'session-workspace.jsonl'),
    jsonl(header('workspace'), message('context', [{ text: context([options.root, other]) }]), sentinel),
  )
  writeFileSync(
    join(chats, 'session-ambiguous.jsonl'),
    jsonl(header('ambiguous'), message('context', [{ text: context() }]), sentinel),
  )
  writeFileSync(join(chats, 'session-oversize.jsonl'), jsonl(header('oversize'), sentinel))
  truncateSync(join(chats, 'session-oversize.jsonl'), 64 * 1024 * 1024 + 1)
  writeFileSync(join(other, 'session.jsonl'), jsonl(header('symlink'), sentinel))
  const link = process.platform === 'win32' ? linkSync : symlinkSync
  link(join(other, 'session.jsonl'), join(chats, 'session-link.jsonl'))
  writeFileSync(transcript, jsonl(header(), message('okay', 'scopedpublicanswer')))
  const owner = join(chats, '..', '.project_root')
  writeFileSync(owner, other)
  expect(scan()).toMatchObject({ added: 0, failed: 1 })
  writeFileSync(owner, nativeRoot(options.root))
  expect(scan({ excludedProjects: ['demo'] }).added).toBe(0)
  expect(scan({ excludedProfiles: ['fixture'] }).added).toBe(0)
  expect(scan({ excludedConversations: [header().sessionId] })).toMatchObject({ added: 0, outsideProject: 7 })
  expect(scan()).toMatchObject({ files: 7, added: 1, failed: 2, outsideProject: 6 })
  expect(find('projectscopecanary')).toEqual([])
  expect(queued()).toHaveLength(1)
  expect(JSON.stringify(queued())).not.toContain('projectscopecanary')
})

it('rolls back the queue on interruption and polls after the registry appears', () => {
  rmSync(join(options.path, 'projects.json'))
  const reports = vi.fn()
  let accepting = false
  const stop = watchGeminiProfile(
    db,
    options,
    (row) => {
      const queued = accept(row)
      if (!accepting) throw new Error('simulated sink interruption')
      return queued
    },
    reports,
    100,
  )
  try {
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ files: 0 }))
    next()
    writeFileSync(transcript, jsonl(header(), message('new', 'repeatablepublic')))
    writeFileSync(
      join(options.path, 'projects.json'),
      JSON.stringify({ projects: { [nativeRoot(options.root)]: 'project' } }),
    )
    vi.advanceTimersByTime(100)
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ added: 0, failed: 1 }))
    expect(queued()).toEqual([])
    expect(find('repeatablepublic')).toEqual([])
    accepting = true
    vi.advanceTimersByTime(100)
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ added: 1, failed: 0 }))
    expect(queued()).toHaveLength(1)
    vi.advanceTimersByTime(100)
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ read: 0 }))
  } finally {
    stop()
  }
  vi.advanceTimersByTime(100)
  expect(reports).toHaveBeenCalledTimes(4)
})

it('keeps unchanged polls read-only and revalidates a replaced ownership marker', () => {
  const marker = join(chats, '..', '.project_root')
  const replacement = join(chats, '..', '.project_root.pending')
  const modified = new Date(start)
  utimesSync(marker, modified, modified)
  writeFileSync(transcript, jsonl(header()))
  const reports = vi.fn()
  const stop = watchGeminiProfile(db, options, accept, reports, 100)
  const exec = vi.spyOn(db, 'exec')
  try {
    vi.advanceTimersByTime(500)
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ files: 1, read: 0 }))
    expect(exec).not.toHaveBeenCalled()

    // Replace the marker without changing its size or timestamp.
    const wrongOwner = nativeRoot(options.root).replace(/t$/, 'x')
    writeFileSync(replacement, wrongOwner)
    utimesSync(replacement, modified, modified)
    renameSync(replacement, marker)
    appendFileSync(transcript, jsonl(message('new', 'restoredowner')))
    vi.advanceTimersByTime(100)
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ added: 0, failed: 1 }))
    expect(queued()).toHaveLength(0)

    writeFileSync(marker, nativeRoot(options.root))
    utimesSync(marker, modified, modified)
    vi.advanceTimersByTime(100)
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ added: 1, failed: 0 }))
    expect(find('restoredowner')).toHaveLength(1)
  } finally {
    stop()
    exec.mockRestore()
  }
})
