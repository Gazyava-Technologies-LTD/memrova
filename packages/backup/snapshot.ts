import { createHash } from 'node:crypto'
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { envelopeSize, openEnvelope, newEnvelope } from './crypto.js'

// Local SQLite snapshots stream through private staging files. Other formats
// (journals, portable data and single-part S3 transfers) keep their own limits.
export const snapshotLimit = 8 * 1024 ** 3
export const manifestLimit = 4 * 1024 ** 2

export function withInput<T>(path: string, use: (fd: number, size: number) => T) {
  const entry = lstatSync(path)
  if (!entry.isFile()) throw new Error('Expected regular archive file')
  const fd = openSync(path, 'r')
  try {
    const current = fstatSync(fd)
    if (!current.isFile() || current.dev !== entry.dev || current.ino !== entry.ino)
      throw new Error('File changed while opening')
    return use(fd, current.size)
  } finally {
    closeSync(fd)
  }
}

function withOutput(path: string, use: (fd: number) => void) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    use(fd)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function consume(fd: number, position: number, length: number, use: (part: Buffer) => void) {
  const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, length))
  while (length > 0) {
    const n = readSync(fd, buffer, 0, Math.min(buffer.length, length), position)
    if (!n) throw new Error('Truncated snapshot')
    use(buffer.subarray(0, n))
    position += n
    length -= n
  }
}

export function readPrefix(fd: number, length: number) {
  const prefix = Buffer.alloc(length)
  let position = 0
  while (position < length) {
    const n = readSync(fd, prefix, position, length - position, position)
    if (!n) throw new Error('Truncated snapshot')
    position += n
  }
  return prefix
}

export function describeFile(path: string) {
  return withInput(path, (fd, bytes) => {
    if (bytes > snapshotLimit) throw new Error('Database exceeds the snapshot size limit')
    const hash = createHash('sha256')
    consume(fd, 0, bytes, (part) => hash.update(part))
    return { bytes, sha256: hash.digest('hex') }
  })
}

export function extractDatabase(
  input: number,
  position: number,
  bytes: number,
  expected: string,
  path: string,
) {
  const hash = createHash('sha256')
  withOutput(path, (output) => {
    consume(input, position, bytes, (part) => {
      hash.update(part)
      writeFileSync(output, part)
    })
    if (hash.digest('hex') !== expected) throw new Error('Archive database checksum mismatch')
  })
}

export function sealSnapshot(output: string, key: Uint8Array, manifest: Buffer, paths: string[]) {
  if (manifest.length > manifestLimit) throw new Error('Snapshot manifest too large')
  const { header, cipher } = newEnvelope(key)
  withOutput(output, (fd) => {
    // The existing v1 format places the tag before the ciphertext. Reserve its
    // space and finalize the header before verification or publication.
    writeFileSync(fd, header)
    writeFileSync(fd, cipher.update(manifest))
    let total = manifest.length
    for (const path of paths) {
      withInput(path, (input, size) => {
        total += size
        if (total > snapshotLimit) throw new Error('Storage exceeds the archive size limit')
        consume(input, 0, size, (part) => writeFileSync(fd, cipher.update(part)))
      })
    }
    writeFileSync(fd, cipher.final())
    const tag = cipher.getAuthTag()
    if (writeSync(fd, tag, 0, tag.length, envelopeSize - tag.length) !== tag.length)
      throw new Error('Incomplete archive header')
  })
}

// The caller owns a private temporary directory. No byte of the plaintext is
// parsed, fed to SQLite or placed in the destination until final() succeeds.
export function unsealSnapshot(source: string, key: Uint8Array, staged: string) {
  withInput(source, (fd, size) => {
    if (size <= envelopeSize || size > snapshotLimit + envelopeSize)
      throw new Error('Invalid or oversized snapshot')
    const decipher = openEnvelope(readPrefix(fd, envelopeSize), key)
    withOutput(staged, (output) => {
      consume(fd, envelopeSize, size - envelopeSize, (part) => writeFileSync(output, decipher.update(part)))
      let last
      try {
        last = decipher.final()
      } catch {
        throw new Error('Archive authentication failed')
      }
      writeFileSync(output, last)
    })
  })
}
