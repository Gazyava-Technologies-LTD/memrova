import { parentPort, workerData } from 'node:worker_threads'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createBackup, verifyBackup } from './server.js'
import { rotateBackups } from './retention.js'

// Only the private staging snapshot is opened here. The worker has no handles
// to the running server's databases.
const { snapshot, directory, key, time, daily } = workerData
let archive: string
let created: boolean
if (daily) {
  const result = rotateBackups(snapshot, join(directory, 'daily'), key, () => time)
  archive = result.archive
  created = result.created
} else {
  archive = join(directory, 'manual-' + randomUUID() + '.mrv')
  createBackup(snapshot, archive, key, new Date(time))
  created = true
}
const manifest = verifyBackup(archive, key)
parentPort!.postMessage({
  archive: basename(archive),
  captured_at: manifest.createdAt,
  databases: manifest.databases.length,
  created,
})
