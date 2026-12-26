import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { maximumBytes, read } from './files.js'

const magic = Buffer.from('MEMROVA-SEALED-1\n')
const nonceBytes = 12
const tagBytes = 16
const overhead = magic.length + nonceBytes + tagBytes
export const archiveLimit = maximumBytes + overhead

function verifyKey(key: Uint8Array) {
  if (key.byteLength !== 32) throw new Error('Recovery key must contain 32 random bytes')
}

export function seal(plain: Uint8Array, key: Uint8Array) {
  verifyKey(key)
  if (plain.byteLength > maximumBytes) throw new Error('Storage exceeds the archive size limit')
  const nonce = randomBytes(nonceBytes)
  const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(magic)
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([magic, nonce, cipher.getAuthTag(), encrypted])
}

export function openSealed(source: string | Buffer, key: Uint8Array) {
  verifyKey(key)
  const archive = typeof source === 'string' ? read(source, archiveLimit) : source
  if (archive.length > archiveLimit) throw new Error('Oversized archive')
  if (archive.length <= overhead || !archive.subarray(0, magic.length).equals(magic)) {
    throw new Error('Unsupported encrypted archive')
  }
  const tag = magic.length + nonceBytes
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, archive.subarray(magic.length, tag)).setAAD(magic)
    decipher.setAuthTag(archive.subarray(tag, overhead))
    return Buffer.concat([decipher.update(archive.subarray(overhead)), decipher.final()])
  } catch {
    throw new Error('Archive authentication failed')
  }
}
