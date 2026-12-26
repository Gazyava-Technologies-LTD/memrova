import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

export interface Change {
  path: string
  before?: string
  after?: string
}

export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

export async function read(path: string) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 16 * 1024 * 1024)
      throw new RangeError(`Unsupported configuration file: ${path}`)
    const buffer = await readFile(path)
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
  } catch (error) {
    if (!missing(error)) throw error
  }
}

async function directory(path: string, create: boolean): Promise<void> {
  try {
    if (!(await lstat(path)).isDirectory()) throw new RangeError(`Expected a real directory: ${path}`)
  } catch (error) {
    if (!missing(error)) throw error
    if (create)
      await mkdir(path, { mode: 0o700 }).catch(async (failure: unknown) => {
        if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') throw failure
        await directory(path, false)
      })
  }
}

export async function subdirectories(profile: string, path: string, create = false) {
  let current = profile
  for (const part of relative(profile, dirname(path)).split(sep).filter(Boolean)) {
    current = join(current, part)
    await directory(current, create)
  }
}

async function replace(path: string, before: string | undefined, after: string | undefined) {
  if ((await read(path)) !== before)
    throw new RangeError(`Configuration changed during registration: ${path}`)
  if (after === undefined) {
    await rm(path)
    return
  }
  const mode = before === undefined ? 0o600 : (await lstat(path)).mode & 0o777
  const temporary = join(dirname(path), `.memrova-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, after, { flag: 'wx', mode })
    await chmod(temporary, mode)
    if ((await read(path)) !== before)
      throw new RangeError(`Configuration changed during registration: ${path}`)
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function commit(profile: string, changes: Change[]) {
  if (!changes.length) return undefined
  const backup = await mkdtemp(join(profile, '.memrova-backup-'))
  await chmod(backup, 0o700)
  for (const change of changes) {
    if (change.before === undefined) continue
    const saved = join(backup, relative(profile, change.path))
    await subdirectories(backup, saved, true)
    await writeFile(saved, change.before, { mode: 0o600, flag: 'wx' })
  }
  const completed: Change[] = []
  try {
    for (const change of changes) {
      await subdirectories(profile, change.path, true)
      await replace(change.path, change.before, change.after)
      completed.push(change)
    }
  } catch (error) {
    const restored = await Promise.allSettled(
      completed.reverse().map((change) => replace(change.path, change.after, change.before)),
    )
    if (restored.some((result) => result.status === 'rejected')) {
      throw new RangeError(`Registration rollback needs review. Backup: ${backup}`)
    }
    throw error
  }
  return backup
}
