import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { maximumBytes, read } from './files.js'

const magic = Buffer.from('MEMROVA-SEALED-1\n')
const nonceBytes = 12
const tagBytes = 16
const tagOffset = magic.length + nonceBytes
export const envelopeSize = tagOffset + tagBytes
export const archiveLimit = maximumBytes + envelopeSize

function verifyKey(key: Uint8Array) {
  if (key.byteLength !== 32) throw new Error('Recovery key must contain 32 random bytes')
}

export function newEnvelope(key: Uint8Array) {
  verifyKey(key)
  const nonce = randomBytes(nonceBytes)
  return {
    header: Buffer.concat([magic, nonce, Buffer.alloc(tagBytes)]),
    cipher: createCipheriv('aes-256-gcm', key, nonce).setAAD(magic),
  }
}

export function openEnvelope(header: Buffer, key: Uint8Array) {
  verifyKey(key)
  if (header.length !== envelopeSize || !header.subarray(0, magic.length).equals(magic))
    throw new Error('Unsupported encrypted archive')
  const nonce = header.subarray(magic.length, tagOffset)
  return createDecipheriv('aes-256-gcm', key, nonce).setAAD(magic).setAuthTag(header.subarray(tagOffset))
}

export function seal(plain: Uint8Array, key: Uint8Array) {
  if (plain.byteLength > maximumBytes) throw new Error('Storage exceeds the archive size limit')
  const { header, cipher } = newEnvelope(key)
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()])
  cipher.getAuthTag().copy(header, tagOffset)
  return Buffer.concat([header, encrypted])
}

export function openSealed(source: string | Buffer, key: Uint8Array) {
  const archive = typeof source === 'string' ? read(source, archiveLimit) : source
  if (archive.length > archiveLimit) throw new Error('Oversized archive')
  if (archive.length <= envelopeSize) throw new Error('Unsupported encrypted archive')
  const decipher = openEnvelope(archive.subarray(0, envelopeSize), key)
  try {
    return Buffer.concat([decipher.update(archive.subarray(envelopeSize)), decipher.final()])
  } catch {
    throw new Error('Archive authentication failed')
  }
}
