import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import {
  atomic,
  canonicalSource,
  ingest,
  prepareCache,
  report,
  type Accept,
  type ImportOptions,
} from './shared.js'
import { slug } from './schema.js'

function verify(source: DatabaseSync) {
  source.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON')
  for (const [table, names] of Object.entries({
    dialogs: ['source', 'id', 'title', 'cwd', 'model', 'started_at', 'updated_at'],
    messages: ['id', 'source', 'dialog_id', 'key', 'seq', 'role', 'ts', 'text'],
  })) {
    const info = source.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)
    if (!info || !/^CREATE TABLE /i.test(String(info.sql))) throw new Error('Unsupported source table')
    const columns = source
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all(table)
      .map((row) => row.name)
    if (names.some((name) => !columns.includes(name))) throw new Error('Unsupported legacy schema')
  }
}

// Opening the live file read-only is essential: a WAL can contain committed
// pages that have not yet reached the main file. Never copy those by hand.
async function withSnapshot<T>(path: string, work: (snapshot: DatabaseSync) => T): Promise<T> {
  if (!statSync(path).isFile()) throw new Error('Expected a database file')
  const temp = mkdtempSync(join(tmpdir(), 'memrova-legacy-'))
  const target = join(temp, 'snapshot.db')
  try {
    const live = new DatabaseSync(path, { readOnly: true, timeout: 5000 })
    try {
      verify(live)
      await backup(live, target)
    } finally {
      live.close()
    }
    const source = new DatabaseSync(target, { readOnly: true })
    try {
      verify(source)
      if (source.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
        throw new Error('Invalid snapshot')
      if (source.prepare('SELECT 1 FROM dialogs GROUP BY source, id HAVING count(*) > 1 LIMIT 1').get()) {
        throw new Error('Ambiguous legacy conversations')
      }
      return work(source)
    } finally {
      source.close()
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export function previewLegacy(path: string) {
  return withSnapshot(path, (source) =>
    source
      .prepare('SELECT source, count(*) AS total FROM messages GROUP BY source ORDER BY source')
      .all()
      .map((row) => ({
        source: slug.safeParse(row.source).success ? canonicalSource(String(row.source)) : 'unknown',
        total: Number(row.total),
      })),
  )
}

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')

export async function importLegacy(cache: DatabaseSync, options: ImportOptions, accept: Accept) {
  if (options.importExisting !== true) throw new Error('Existing history import requires explicit consent')
  prepareCache(cache, options)
  return withSnapshot(options.path, (snapshot) => {
    const result = report()
    const rows = snapshot
      .prepare(
        `
      SELECT m.source, m.dialog_id, m.key, m.seq, m.role, m.ts, m.text,
             d.title, d.cwd, d.model
      FROM messages m LEFT JOIN dialogs d ON d.id=m.dialog_id AND d.source=m.source
      ORDER BY m.source, m.dialog_id, m.seq, m.id
    `,
      )
      .iterate()
    let done = false
    while (!done) {
      atomic(cache, () => {
        for (let i = 0; i < 128; i++) {
          const item = rows.next()
          if (item.done) {
            done = true
            break
          }
          const row = item.value
          const role = str(row.role)
          ingest(
            cache,
            options,
            {
              source: str(row.source),
              conversation: str(row.dialog_id),
              key: str(row.key),
              cwd: str(row.cwd),
              seq: Number(row.seq),
              time: row.ts,
              role,
              kind: role === 'tool' ? 'tool_result' : 'text',
              origin: 'legacy',
              text: str(row.text),
              title: str(row.title),
              model: str(row.model),
            },
            result,
            accept,
          )
        }
      })
    }
    return result
  })
}
