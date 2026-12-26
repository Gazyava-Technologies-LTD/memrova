import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { acquireWriter } from './lock.js'

export const maximumBytes = 128 * 1024 * 1024
export const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
export const json = (data: unknown) => Buffer.from(JSON.stringify(data) + '\n')

export function read(path: string, limit = maximumBytes) {
  const info = lstatSync(path)
  if (!info.isFile() || info.size > limit) throw new Error('Invalid or oversized file')
  return readFileSync(path)
}

export function syncDirectory(path: string) {
  if (process.platform === 'win32') return
  const descriptor = openSync(path, 'r')
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

export function write(path: string, data: Uint8Array) {
  const descriptor = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(descriptor, data)
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

export function publish(path: string, data: Uint8Array) {
  publishFile(path, (temporary) => write(temporary, data))
}

export function publishFile(path: string, prepare: (temporary: string) => void) {
  const parent = dirname(path)
  const temporary = join(parent, '.memrova-' + randomUUID())
  try {
    prepare(temporary)
    linkSync(temporary, path)
    syncDirectory(parent)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}

function syncTree(path: string) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) syncTree(join(path, entry.name))
  }
  syncDirectory(path)
}

export function freshDirectory<T>(path: string, action: () => T): T {
  mkdirSync(path, { mode: 0o700 })
  const release = acquireWriter(path)
  let result: T
  try {
    result = action()
    syncTree(path)
    syncDirectory(dirname(path))
  } catch (error) {
    rmSync(path, { recursive: true, force: true })
    throw error
  }
  release()
  syncDirectory(path)
  return result
}

export function separate(source: string, output: string) {
  const sourcePath = realpathSync(source)
  const outputPath = resolve(output)
  const canonical = join(realpathSync(dirname(outputPath)), basename(outputPath))
  const path = relative(sourcePath, canonical)
  if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)) {
    throw new Error('Destination must be outside the source storage directory')
  }
}
