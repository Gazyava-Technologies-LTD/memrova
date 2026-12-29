import { DatabaseSync } from 'node:sqlite'
import {
  copyFileSync,
  realpathSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  renameSync,
  readFileSync,
  statSync,
  utimesSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, describe, vi } from 'vitest'
import { cache, sink } from '../apps/daemon/cache.js'
import { transaction } from '../packages/database/index.js'
import { searchMessages } from '../packages/database/messages.js'
import { importExport } from '../packages/adapters/exports.js'
import { scanOpenCode, watchOpenCode } from '../packages/adapters/opencode-live.js'
import * as stamps from '../packages/adapters/file-stamp.js'
import { hash, type Accept } from '../packages/adapters/shared.js'

const clean: (() => void)[] = []
afterEach(() => {
  for (const close of clean.splice(0).reverse()) close()
  vi.useRealTimers()
})
const stream = 'project:example'
const start = Date.parse('2026-03-05T00:00:00Z')
for (const version of ['1.19.6', '2.6.7'] as const)
  describe('OpenCode ' + version, () => {
    const modern = version === '2.6.7'
    function fixture(local = false) {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-live-')))
      const root = join(base, 'project'),
        path = join(base, 'opencode.db'),
        home = join(base, 'cache')
      mkdirSync(root)
      const raw = new DatabaseSync(path)
      const session = modern ? 'session_v2' : 'session'
      const message = modern ? 'session_message' : 'message'
      const part = modern ? 'session_part' : 'part'
      function addSession(id = 'ses_1', directory = root) {
        raw
          .prepare(`INSERT INTO ${session} VALUES(?,'global',?,?,NULL,NULL,NULL,NULL,NULL,?)`)
          .run(id, directory, version, start - 200)
      }
      // The schema and first session are one fixture. No reader observes the intermediate DDL.
      raw.exec('PRAGMA journal_mode=WAL')
      transaction(raw, () => {
        raw.exec(`
          CREATE TABLE migration(id TEXT PRIMARY KEY,time_completed INTEGER);
          INSERT INTO migration VALUES('${modern ? '20261220221803_clear_env_secret' : '20260622202450_simplify_session_input'}',0);
          CREATE TABLE ${session}(id TEXT PRIMARY KEY,project_id TEXT,directory TEXT,version TEXT,parent_id TEXT,workspace_id TEXT,fork_session_id TEXT,fork_boundary TEXT,revert TEXT,time_created INT);
          CREATE TABLE ${message}(id TEXT PRIMARY KEY,session_id TEXT,time_created INT,time_updated INT,data TEXT,type TEXT,seq INT);
          CREATE TABLE ${part}(id TEXT,ordinal INT,message_id TEXT,session_id TEXT,time_updated INT,data TEXT,type TEXT);`)
        addSession()
      })
      function add(
        n: number,
        body: string,
        opts: {
          assistant?: boolean
          partial?: boolean
          sessionID?: string
          time?: number
          inline?: boolean
        } = {},
      ) {
        const sessionID = opts.sessionID ?? 'ses_1',
          id = 'msg_' + n
        const created = opts.time ?? start + n * 10
        const role = opts.assistant ? 'assistant' : 'user'
        const time = { created, ...(opts.assistant && !opts.partial ? { completed: created + 1 } : {}) }
        const data = modern
          ? {
              time,
              ...(opts.assistant
                ? { model: { id: 'fixture' }, content: opts.inline ? [{ type: 'text', text: body }] : [] }
                : { text: body }),
            }
          : { time, role, ...(opts.assistant ? { parentID: 'msg_1', path: { cwd: root } } : {}) }
        raw
          .prepare(`INSERT INTO ${message} VALUES(?,?,?,?,?,?,?)`)
          .run(id, sessionID, created, created, JSON.stringify(data), role, n)
        if (!modern || (opts.assistant && !opts.inline)) {
          for (const [index, content] of [
            { type: 'reasoning', text: 'HiddenReasoning' },
            { type: 'text', text: body },
          ].entries()) {
            raw
              .prepare(`INSERT INTO ${part} VALUES(?,?,?,?,?,?,?)`)
              .run('prt_' + index, index, id, sessionID, created, JSON.stringify(content), content.type)
          }
        }
      }
      let db = cache(home, local)
      clean.push(() => {
        if (raw.isOpen) raw.close()
        db.close()
        rmSync(base, { recursive: true, force: true })
      })
      const options = { path, root, project: 'example', profile: 'work', harnessVersion: version }
      const scan = (now: number, extra = {}, accept: Accept = sink(db, stream, local)) =>
        scanOpenCode(db, { ...options, ...extra }, accept, now)
      return {
        raw,
        root,
        path,
        base,
        message,
        part,
        session,
        addSession,
        add,
        // The watcher starts after seeding. Keep subsequent writes and all sink commits independent.
        seed(count: number, prefix: string, opts?: Parameters<typeof add>[2]) {
          transaction(raw, () => {
            for (let n = 1; n <= count; n++) add(n, prefix + n, opts)
          })
        },
        db: () => db,
        options,
        scan,
        restart: () => {
          db.close()
          db = cache(home, local)
        },
        search: (query: string) => searchMessages(db, query, 10, stream),
        rows: () =>
          db
            .prepare('SELECT redacted_text FROM messages ORDER BY seq')
            .all()
            .map((row) => row.redacted_text),
        queued: () => db.prepare('SELECT operation FROM outbox').all(),
      }
    }

    it('skips existing history, handles an in-flight reply in WAL, skips retries and persists across restart', () => {
      const f = fixture()
      f.add(0, 'Preexisting', { time: start - 100 })
      expect(f.scan(start).added).toBe(0)
      f.add(1, 'VisibleOne')
      f.add(2, 'VisibleTwo', { assistant: true, partial: true })
      expect(f.scan(start + 50).added).toBe(1)
      expect(f.rows()).toEqual(['VisibleOne'])
      f.restart()
      f.raw
        .prepare(`UPDATE ${f.message} SET data=json_set(data,'$.time.completed',?) WHERE id='msg_2'`)
        .run(start + 32)
      expect(f.scan(start + 90).added).toBe(1)
      expect(f.scan(start + 99).added).toBe(0)
      expect(f.rows()).toEqual(['VisibleOne', 'VisibleTwo'])
      expect(f.search('VisibleTwo')).toHaveLength(1)
      expect(f.queued()).toHaveLength(2)
      expect(JSON.stringify(f.queued())).not.toMatch(/HiddenReasoning|Preexisting|memrova-live-/)
      expect(f.db().prepare('SELECT id FROM messages ORDER BY seq LIMIT 1').get()?.id).toBe(
        hash(hash('opencode', 'work', 'ses_1'), 'msg_1'),
      )
    })

    it('rejects other projects, children, reverted and ignored sessions and masks secrets before the outbox', () => {
      const f = fixture()
      f.scan(start)
      f.addSession('ses_foreign', f.base)
      f.add(1, 'OtherProject', { sessionID: 'ses_foreign' })
      for (const [i, column] of ['parent_id', 'workspace_id', 'revert'].entries()) {
        const sessionID = 'ses_hidden' + i
        f.addSession(sessionID)
        f.raw.prepare(`UPDATE ${f.session} SET ${column}=? WHERE id=?`).run('excluded', sessionID)
        f.add(i + 2, 'HiddenSession', { sessionID })
      }
      f.add(5, 'SafePrefix password=TestSyntheticValue')
      expect(f.scan(start + 100).added).toBe(1)
      expect(f.search('SafePrefix')).toHaveLength(1)
      expect(JSON.stringify(f.queued())).not.toMatch(/OtherProject|HiddenSession|TestSyntheticValue/)
      writeFileSync(join(f.root, '.memoryignore'), '*')
      f.add(6, 'IgnoredActivity')
      f.scan(start + 110)
      expect(f.search('IgnoredActivity')).toHaveLength(0)
    })

    it('keeps already present rows out of live history even with a future clock or matching millisecond', () => {
      const f = fixture()
      f.add(1, 'ClockSkew', { time: start + 5 })
      f.add(2, 'EqualStart', { time: start })
      expect(f.scan(start).added).toBe(0)
      f.restart()
      f.add(3, 'AfterOptIn')
      expect(f.scan(start + 50).added).toBe(1)
      expect(f.rows()).toEqual(['AfterOptIn'])
    })

    it('skips filtered and erroneous replies and reconciles the supported visible text', () => {
      const f = fixture()
      f.scan(start)
      f.add(1, 'Visible')
      f.add(2, 'FilteredReply', { assistant: true })
      f.add(3, 'FailedReply', { assistant: true })
      f.add(4, 'ValidAnswer', { assistant: true, inline: modern })
      f.raw.exec(`UPDATE ${f.message} SET data=json_set(data,'$.finish','content-filter') WHERE id='msg_2';
         UPDATE ${f.message} SET data=json_set(data,'$.error','failure') WHERE id='msg_3'`)
      expect(f.scan(start + 50).added).toBe(2)
      expect(f.rows()).toEqual(['Visible', 'ValidAnswer'])
      if (modern)
        f.raw.exec(`UPDATE ${f.message} SET data=json_set(data,'$.text','Corrected') WHERE id='msg_1'`)
      else
        f.raw.exec(
          `UPDATE ${f.part} SET data=json_set(data,'$.text','Corrected') WHERE message_id='msg_1' AND type='text'`,
        )
      expect(f.scan(start + 60).updated).toBe(1)
      expect(f.search('Corrected')).toHaveLength(1)
      expect(f.search('Visible')).toHaveLength(0)
    })

    it('isolates malformed sessions and retries supported data after a repair', () => {
      const f = fixture()
      f.scan(start)
      f.addSession('ses_good')
      f.add(1, 'Recoverable')
      f.add(2, 'OtherSession', { sessionID: 'ses_good' })
      const data = f.raw.prepare(`SELECT data FROM ${f.message} WHERE id='msg_1'`).get()!.data!
      f.raw.exec(`UPDATE ${f.message} SET data='{' WHERE id='msg_1'`)
      expect(f.scan(start + 50)).toMatchObject({ blocked: 1, stopped: 'unknown_format', added: 1 })
      expect(f.rows()).toEqual(['OtherSession'])
      f.raw.prepare(`UPDATE ${f.message} SET data=? WHERE id='msg_1'`).run(data)
      expect(f.scan(start + 60)).toMatchObject({ blocked: 0, added: 1 })
    })

    it('does not recover a pending reply completed while the source was private and unavailable', () => {
      const f = fixture()
      f.scan(start)
      transaction(f.raw, () => {
        f.add(1, 'PublicQuestion')
        f.add(2, 'PrivateCompletion', { assistant: true, partial: true })
      })
      f.scan(start + 21)
      f.raw
        .prepare(`UPDATE ${f.message} SET data=json_set(data,'$.time.completed',?) WHERE id='msg_2'`)
        .run(start + 28)
      expect(() => f.scan(start + 22, { privateMode: true, path: f.path + '.absent' })).toThrow()
      f.restart()
      f.scan(start + 40)
      expect(f.rows()).toEqual(['PublicQuestion'])
      expect(f.search('PublicQuestion')).toHaveLength(1)
      expect(f.search('PrivateCompletion')).toHaveLength(0)
      const queued = f.queued()
      expect(queued).toHaveLength(1)
      expect(JSON.stringify(queued)).toContain('PublicQuestion')
      expect(JSON.stringify(queued)).not.toContain('PrivateCompletion')
    }, 15_000)

    it('does not follow a replacement project symlink on an active profile', () => {
      const f = fixture()
      f.scan(start)
      renameSync(f.root, f.root + '-old')
      const foreign = join(f.base, 'other')
      mkdirSync(foreign)
      symlinkSync(foreign, f.root, process.platform === 'win32' ? 'junction' : 'dir')
      f.addSession('ses_new', foreign)
      f.add(1, 'ChangedRoot', { sessionID: 'ses_new' })
      expect(() => f.scan(start + 50)).toThrow()
      expect(f.rows()).toEqual([])
    })

    it('recovers turns written after first authorization when a busy reader cannot take its initial snapshot', () => {
      const f = fixture()
      f.add(1, 'Earlier', { time: start - 50 })
      f.add(2, 'EqualBoundary', { time: start })
      f.raw.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE')
      try {
        expect(() => f.scan(start)).toThrow(/locked|busy/)
      } finally {
        f.raw.exec('COMMIT')
      }
      f.add(3, 'WhileWaiting')
      f.add(4, 'StillFuture', { time: start + 1000 })
      f.restart()
      expect(f.scan(start + 50).added).toBe(1)
      expect(f.scan(start + 1200).added).toBe(0)
      expect(f.rows()).toEqual(['WhileWaiting'])
    })

    it('checks long-running replies by ID without replaying newer history on each WAL update', () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(start)
      const f = fixture(true)
      const reports: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 500)
      clean.push(stop)
      f.add(1, 'DelayedAnswer', { assistant: true, partial: true })
      for (let n = 2; n < 22; n++) f.add(n, 'Intervening' + n)
      vi.setSystemTime(start + 10_000)
      vi.advanceTimersByTime(500)
      expect(reports.at(-1)).toMatchObject({ added: 20, partial: 1 })
      f.add(22, 'LatestActivity', { time: start + 10_550 })
      vi.advanceTimersByTime(500)
      expect(reports.at(-1)).toMatchObject({ added: 1, known: 0, partial: 1 })
      f.raw
        .prepare(`UPDATE ${f.message} SET data=json_set(data,'$.time.completed',?) WHERE id='msg_1'`)
        .run(start + 11_001)
      vi.advanceTimersByTime(500)
      expect(reports.at(-1)).toMatchObject({ added: 1, known: 1, partial: 0 })
      expect(f.search('DelayedAnswer')).toHaveLength(1)
      expect(f.db().prepare('SELECT seq FROM messages WHERE redacted_text=?').get('DelayedAnswer')?.seq).toBe(
        modern ? 1 : 0,
      )
      expect(
        f.db().prepare('SELECT seq FROM messages WHERE redacted_text=?').get('LatestActivity')?.seq,
      ).toBe(modern ? 22 : 21)
    })

    it('observes WAL commits published after the last file stamp was seen', () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(start)
      const f = fixture(true)
      // The writer can finish flushing frames before updating the WAL index.
      // Neither the database nor WAL metadata must change at publication time.
      const frozen = vi.spyOn(stamps, 'fileStamp').mockReturnValue('already-observed')
      clean.push(() => frozen.mockRestore())
      const reports: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 500)
      clean.push(stop)
      f.add(1, 'CommittedAfterFlush')
      vi.advanceTimersByTime(500)
      expect(f.rows()).toEqual(['CommittedAfterFlush'])
      f.raw.exec("INSERT INTO migration VALUES('99999999999999_drift',1)")
      vi.advanceTimersByTime(500)
      expect(reports.at(-1)).toMatchObject({ blocked: 1 })
      f.raw.exec("DELETE FROM migration WHERE id='99999999999999_drift'")
      vi.advanceTimersByTime(500)
      expect(reports.at(-1)).toMatchObject({ blocked: 0 })
      expect(f.rows()).toEqual(['CommittedAfterFlush'])
    })

    it('does not replay a verified unchanged snapshot every minute', () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(start)
      const f = fixture(true)
      f.scan(start)
      f.add(1, 'AlreadyReconciled')
      vi.setSystemTime(start + 100)
      const reports: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 500)
      clean.push(stop)
      expect(reports.at(-1)).toMatchObject({ added: 1 })

      vi.advanceTimersByTime(180_000)
      expect(reports).toHaveLength(1)

      f.add(2, 'WalArrival', { time: Date.now() })
      vi.advanceTimersByTime(500)
      expect(reports.at(-1)).toMatchObject({ added: 1 })
      expect(f.rows()).toEqual(['AlreadyReconciled', 'WalArrival'])
    })

    it('rechecks session scope independently of database changes', () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(start)
      const f = fixture(true)
      f.scan(start)
      const pendingDirectory = join(f.root, 'temporarily-absent')
      f.addSession('ses_pending', pendingDirectory)
      f.add(1, 'ResolvesLater', { sessionID: 'ses_pending' })
      vi.setSystemTime(start + 100)
      const reports: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 500)
      clean.push(stop)
      expect(reports.at(-1)).toMatchObject({ added: 0 })

      mkdirSync(pendingDirectory)
      vi.advanceTimersByTime(61_000)
      expect(reports.at(-1)).toMatchObject({ added: 1 })
      expect(f.rows()).toEqual(['ResolvesLater'])
    })

    it('reconciles an older edit after replacement has kept the database size and mtime', () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(start)
      const f = fixture(true)
      f.scan(start)
      f.add(1, 'BeforeSwap')
      f.raw.exec('PRAGMA journal_mode=DELETE')
      f.raw.close()
      const replacement = f.path + '.next'
      copyFileSync(f.path, replacement)
      const writer = new DatabaseSync(replacement)
      try {
        writer.exec(`UPDATE ${modern ? f.message : f.part}
          SET data=replace(data,'BeforeSwap','AfterSwap!')`)
      } finally {
        writer.close()
      }
      const modified = new Date(start)
      utimesSync(f.path, modified, modified)
      utimesSync(replacement, modified, modified)
      expect(statSync(replacement).size).toBe(statSync(f.path).size)
      expect(statSync(replacement).mtimeMs).toBe(statSync(f.path).mtimeMs)

      vi.setSystemTime(start + 10_000)
      const reports: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 500)
      clean.push(stop)
      expect(f.rows()).toEqual(['BeforeSwap'])
      renameSync(replacement, f.path)
      vi.advanceTimersByTime(500)
      expect(reports.at(-1)).toMatchObject({ updated: 0 })
      vi.advanceTimersByTime(60_000)
      expect(reports.at(-1)).toMatchObject({ updated: 1 })
      expect(f.rows()).toEqual(['AfterSwap!'])
    })

    it('does not leave an already observed future timestamp pending until the next WAL write', () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(start)
      const f = fixture(true)
      f.scan(start)
      f.add(1, 'ReadyByClock', { time: start + 10_000 })
      const reports: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 500)
      clean.push(stop)
      expect(reports.at(-1)).toMatchObject({ added: 0, partial: 1 })

      vi.advanceTimersByTime(10_500)
      expect(reports.at(-1)).toMatchObject({ added: 1, partial: 0 })
      expect(f.rows()).toEqual(['ReadyByClock'])
    })

    it('reconciles an unfinished reply outside the ID budget even without another WAL event', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(start + 10_000)
      const f = fixture(true)
      f.scan(start)
      f.seed(257, 'Unfinished', { assistant: true, partial: true })
      const reports: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 500)
      clean.push(stop)
      const drain = async () => {
        for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve))
      }
      await drain()
      expect(reports.at(-1)).toMatchObject({ added: 0, partial: 257 })
      f.raw
        .prepare(`UPDATE ${f.message} SET data=json_set(data,'$.time.completed',?) WHERE id='msg_257'`)
        .run(start + 10_100)
      vi.advanceTimersByTime(500)
      await drain()
      expect(reports.at(-1)).toMatchObject({ added: 0, partial: 256 })
      expect(f.rows()).toEqual([])
      vi.setSystemTime(start + 71_000)
      vi.advanceTimersByTime(500)
      await drain()
      expect(reports.at(-1)).toMatchObject({ added: 1, partial: 256 })
      expect(f.rows()).toEqual(['Unfinished257'])
    })

    it('serves other work between batches, releases a cancelled snapshot and recovers without duplicates', async () => {
      const f = fixture(true)
      f.scan(start)
      f.seed(200, 'SweepRow')
      const reports: unknown[] = []
      const startWatcher = () => {
        const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => reports.push(r), 100)
        clean.push(stop)
        return stop
      }
      const stop = startWatcher()
      const committed = f.rows().length
      expect(committed).toBeGreaterThan(0)
      expect(committed).toBeLessThan(200)
      expect(f.db().isTransaction).toBe(false)
      expect(reports).toEqual([{ scanning: true }])
      f.add(201, 'AddedDuringFirstScan')
      stop()
      stop()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(f.rows()).toHaveLength(committed)
      expect(f.raw.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy).toBe(0)
      f.restart()
      startWatcher()
      const inserted = Date.now()
      f.add(202, 'AddedDuringRetry', { time: inserted })
      await expect.poll(() => f.rows().length, { timeout: 4000 }).toBe(202)
      expect(reports).toContainEqual(expect.objectContaining({ added: 201 - committed, known: committed }))
      expect(f.search('AddedDuringRetry')).toHaveLength(1)
      expect(f.db().prepare('SELECT count(*) n FROM sync_revisions').get()?.n).toBe(202)
      expect(f.queued()).toHaveLength(0)
    })

    it('rolls back the failing batch and retries it on the next scan', async () => {
      const f = fixture(true)
      f.scan(start)
      f.seed(160, 'RetryRow')
      let count = 0
      const store = sink(f.db(), stream, true)
      const reports: unknown[] = []
      const stop = watchOpenCode(
        f.db(),
        f.options,
        (row) => {
          if (++count === 77) throw Error('Temporary sink failure')
          return store(row)
        },
        (r) => reports.push(r),
        100,
      )
      clean.push(stop)
      await expect.poll(() => f.rows().length, { timeout: 4000 }).toBe(160)
      expect(reports).toContainEqual({ unavailable: true, added: 64, updated: 0 })
      expect(reports.at(-1)).toMatchObject({ added: 96, known: 64 })
      expect(f.db().prepare('SELECT count(*) n FROM sync_revisions').get()?.n).toBe(160)
    })

    it('never backfills private or paused messages, even after an unavailable source and a later export', () => {
      const f = fixture()
      f.scan(start)
      f.add(1, 'PrivateMarker')
      f.scan(start + 15, { privateMode: true })
      f.add(2, 'PrivateReply', { assistant: true, partial: true })
      f.scan(start + 22, { paused: true })
      f.raw
        .prepare(`UPDATE ${f.message} SET data=json_set(data,'$.time.completed',?) WHERE id='msg_2'`)
        .run(start + 38)
      f.add(3, 'PrivateInGap')
      f.restart()
      f.scan(start + 40)
      f.add(5, 'PublicMarker')
      expect(f.scan(start + 60).added).toBe(1)
      expect(f.rows()).toEqual(['PublicMarker'])
      const messages = [1, 3, 5].map((n) => {
        const id = 'msg_' + n,
          time = { created: start + n * 10 },
          text = n === 5 ? 'PublicMarker' : 'PrivateMarker'
        return modern
          ? { id, type: 'user', text, time }
          : {
              info: { id, sessionID: 'ses_1', role: 'user', time },
              parts: [{ sessionID: 'ses_1', messageID: id, type: 'text', text }],
            }
      })
      const path = join(f.base, 'export.json')
      const info = {
        id: 'ses_1',
        projectID: 'global',
        time: { created: start },
        ...(modern ? { location: { directory: f.root } } : { version, directory: f.root }),
      }
      writeFileSync(path, JSON.stringify({ info, messages }))
      expect(
        importExport(
          f.db(),
          { ...f.options, source: 'opencode', importExisting: true, path },
          sink(f.db(), stream),
        ).added,
      ).toBe(0)
      expect(f.search('PrivateMarker')).toHaveLength(0)
      expect(f.queued()).toHaveLength(1)
    })

    it('recovers after a failed sink, ignores changes from a different schema and never alters the source', () => {
      const f = fixture(true)
      f.scan(start)
      f.add(1, 'RetryRecord')
      f.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      const before = readFileSync(f.path)
      const fail = () => {
        throw Error('write refused')
      }
      expect(() => f.scan(start + 11, {}, fail)).toThrow()
      expect(f.rows()).toEqual([])
      expect(f.scan(start + 12).added).toBe(1)
      expect(f.queued()).toEqual([])
      expect(readFileSync(f.path)).toEqual(before)
      f.raw.exec("INSERT INTO migration VALUES('99999999999999_drift',1)")
      f.add(2, 'UnknownFormat')
      expect(() => f.scan(start + 40)).toThrow()
      expect(f.rows()).toEqual(['RetryRecord'])
    })

    it('handles delayed file creation, rotation and a symlink without treating a different DB as authorized', async () => {
      const f = fixture(true)
      f.raw.close()
      renameSync(f.path, f.path + '.held')
      const results: unknown[] = []
      const stop = watchOpenCode(f.db(), f.options, sink(f.db(), stream, true), (r) => results.push(r), 100)
      clean.push(stop)
      if (process.platform !== 'win32') {
        symlinkSync(f.path + '.held', f.path)
        expect(() => f.scan(start)).toThrow()
        rmSync(f.path)
      }
      renameSync(f.path + '.held', f.path)
      const writer = new DatabaseSync(f.path)
      try {
        const now = Date.now() + 1
        const data = modern
          ? { text: 'FreshArrival', time: { created: now } }
          : { role: 'user', time: { created: now } }
        writer
          .prepare(`INSERT INTO ${f.message} VALUES('msg_live','ses_1',?,?,?,'user',1)`)
          .run(now, now, JSON.stringify(data))
        if (!modern)
          writer
            .prepare(`INSERT INTO ${f.part} VALUES('prt_1',1,'msg_live','ses_1',?,?, 'text')`)
            .run(now, JSON.stringify({ type: 'text', text: 'FreshArrival' }))
        await expect.poll(() => f.rows(), { timeout: 4000 }).toEqual(['FreshArrival'])
        expect(results).toContainEqual({ unavailable: true })
      } finally {
        writer.close()
      }
    })
  })
