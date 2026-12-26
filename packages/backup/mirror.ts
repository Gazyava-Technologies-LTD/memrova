import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { seal } from './crypto.js'
import { json, publish, separate, syncDirectory, write } from './files.js'
import { loadJournal } from './server.js'
import { collectJournal, lineage, matchJournal, readJournal } from './storage.js'

export interface JournalMirror {
  path: string
  key: Uint8Array
}

// Called synchronously by the server holding the writer lock. The destination
// is a dedicated file in an operator-controlled directory on separate storage.
export function mirrorJournal(home: string, { path, key }: JournalMirror) {
  separate(home, path)
  const current = readJournal(collectJournal(home, lineage(home), false))
  const sealed = seal(json(current), key)
  if (!existsSync(path)) return publish(path, sealed)
  const previous = loadJournal(path, key)
  matchJournal(previous.source, previous.createdAt, previous.streams, current)
  const streams = new Map(current.streams.map((s) => [s.project, new Set(s.ids)]))
  for (const { project, ids } of previous.streams) {
    if (ids.some((id) => !streams.get(project)?.has(id)))
      throw new Error('Deletion journal has additional tombstones')
  }
  const parent = dirname(path)
  const temp = join(parent, '.memrova-' + randomUUID())
  try {
    write(temp, sealed)
    renameSync(temp, path)
    syncDirectory(parent)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}
