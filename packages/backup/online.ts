import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statfsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, type DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { connect, file } from '../database/index.js'
import { snapshotLimit } from './snapshot.js'
import { separate } from './files.js'
import { lineage, measure, supportedStorage } from './storage.js'
import { mirrorJournal, type JournalMirror } from './mirror.js'

export function onlineDirectory(home: string, directory: string, journal: JournalMirror) {
  const entry = lstatSync(directory)
  if (!entry.isDirectory() || (process.getuid && (entry.uid !== process.getuid() || entry.mode & 0o077)))
    throw new RangeError('Choose an existing private backup directory')
  const target = realpathSync(directory)
  separate(home, target)
  separate(target, home)
  separate(target, journal.path)
  return target
}

type Result = { archive: string; captured_at: string; databases: number; created: boolean }
async function publish(snapshot: string, directory: string, key: Uint8Array, time: number, daily: boolean) {
  return new Promise<Result>((resolve, reject) => {
    const worker = new Worker(new URL('./online-worker.js', import.meta.url), {
      workerData: { snapshot, directory, key, time, daily },
      // Keep worker scratch files on the same private volume checked below.
      env: { TMPDIR: snapshot, TEMP: snapshot, TMP: snapshot },
      execArgv: [],
    })
    let result: Result | undefined
    worker.once('message', (message) => {
      result = message
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (!code && result) resolve(result)
      else reject(new Error('Snapshot worker failed'))
    })
  })
}

function capacity(path: string, bytes: number) {
  const { bavail, bsize } = statfsSync(path)
  if (bavail * bsize < bytes + 16 * 1024 * 1024) throw new Error('Insufficient snapshot space')
}

// Called by the server holding the writer lease. The synchronous section pins
// every WAL read transaction before any other JS request can commit changes.
async function capture(home: string, snapshot: string, directory: string) {
  const readers: { db: DatabaseSync; path: string }[] = []
  const time = Date.now()
  try {
    mkdirSync(join(snapshot, 'projects'), { mode: 0o700 })
    lineage(snapshot, lineage(home))
    let bytes = 0
    for (const project of supportedStorage(home)) {
      const db = connect(file(home, project ?? undefined), false, true).db
      readers.push({ db, path: file(snapshot, project ?? undefined) })
      db.exec('BEGIN')
      if (db.prepare('PRAGMA journal_mode').get()!.journal_mode !== 'wal')
        throw new Error('Online snapshots require WAL')
      measure(db, project)
      bytes +=
        Number(db.prepare('PRAGMA page_size').get()!.page_size) *
        Number(db.prepare('PRAGMA page_count').get()!.page_count)
      if (bytes > snapshotLimit) throw new Error('Storage exceeds the archive size limit')
    }
    capacity(snapshot, bytes * 5)
    capacity(directory, bytes)
    for (const { db, path } of readers) {
      await backup(db, path, { rate: 64 })
    }
    return time
  } finally {
    for (const { db } of readers) db.close()
  }
}

export async function onlineBackup(
  home: string,
  destination: string,
  journal: JournalMirror,
  daily: boolean,
) {
  const directory = onlineDirectory(home, destination, journal)
  const snapshot = mkdtempSync(join(tmpdir(), 'memrova-live-'))
  try {
    const time = await capture(home, snapshot, directory)
    // An archive must have an independently published deletion journal at
    // least as recent as its capture boundary, including newly added projects.
    mirrorJournal(home, journal)
    return await publish(snapshot, directory, journal.key, time, daily)
  } finally {
    rmSync(snapshot, { recursive: true, force: true })
  }
}
