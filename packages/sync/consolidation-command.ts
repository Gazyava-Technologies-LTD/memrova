import { lstatSync, statfsSync } from 'node:fs'
import { acquireWriter } from '../backup/lock.js'
import { measure, projectList, withDatabase } from '../backup/storage.js'
import { file, validProject } from '../database/index.js'
import { applyConsolidation, previewConsolidation } from './consolidation.js'
import { SyncError } from './protocol.js'

export function consolidateProject(home: string, project: string, after?: string, confirmation?: string) {
  if (!validProject.test(project)) throw new RangeError('Provide a project ID')
  if (!lstatSync(home).isDirectory()) throw new RangeError('Provide a server storage directory')
  if (confirmation !== undefined && !/^[a-f0-9]{64}$/.test(confirmation))
    throw new RangeError('Provide the confirmation from the preview')
  const release = acquireWriter(home)
  try {
    if (!projectList(home).includes(project)) throw new SyncError(404, 'unknown_project')
    return withDatabase(
      home,
      project,
      (db) => {
        measure(db, project)
        const stream = 'project:' + project
        if (confirmation === undefined) return previewConsolidation(db, stream, after)
        const { bavail, bsize } = statfsSync(file(home, project))
        if (bavail * bsize < 16 * 1024 * 1024) throw new SyncError(503, 'storage_reserve')
        db.exec('PRAGMA synchronous=FULL')
        return applyConsolidation(db, stream, confirmation, after)
      },
      confirmation === undefined,
    )
  } finally {
    release()
  }
}
