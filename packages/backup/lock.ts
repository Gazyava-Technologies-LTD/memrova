import { mkdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { directory } from '../database/index.js'

export function acquireWriter(home: string): () => void {
  const lock = join(directory(home), '.memrova-writer')
  try {
    mkdirSync(lock, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Storage is in use or a previous writer stopped without closing')
    }
    throw error
  }
  let released = false
  return () => {
    if (released) return
    rmdirSync(lock)
    released = true
  }
}
