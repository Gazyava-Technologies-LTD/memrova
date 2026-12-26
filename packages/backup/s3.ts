import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { S3Client, GetObjectCommand, PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3'
import { z } from 'zod'
import { describeFile } from './snapshot.js'
import { read, syncDirectory } from './files.js'
import { verifyBackup } from './server.js'

// Single-PUT compatibility across providers. No multipart state is created.
export const transferLimit = 4 * 1024 ** 3
const field = z.string().regex(/^[!-~]{1,4096}$/)
const configSchema = z.strictObject({
  endpoint: z.string().max(2048),
  bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  region: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  accessKeyId: field,
  secretAccessKey: field,
  sessionToken: field.optional(),
})

// The operator specifies a single origin and independent credentials for this
// action. Never fall back to a machine role or a default credential profile.
function destination(path: string) {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)))
      throw new Error()
    const { endpoint, region, bucket, ...credentials } = configSchema.parse(
      JSON.parse(read(path, 16384).toString('utf8')),
    )
    const url = new URL(endpoint)
    if (
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      (endpoint !== url.origin && endpoint !== url.origin + '/')
    )
      throw new Error()
    const client = new S3Client({
      endpoint: url.origin,
      region,
      credentials,
      forcePathStyle: true,
      followRegionRedirects: false,
      maxAttempts: 1,
      // Never let SDK diagnostics (including requests) escape to the terminal.
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      requestChecksumCalculation: 'WHEN_REQUIRED',
    })
    return { client, bucket }
  } catch {
    throw new RangeError('Check private S3 configuration, endpoint and file permissions')
  }
}

function object(bucket: string, hash: string) {
  return { Bucket: bucket, Key: 'memrova/v1/' + hash + '.mrv' }
}

async function fetchArchive(client: S3Client, bucket: string, hash: string, output?: number) {
  const { Body, ContentLength } = await client.send(new GetObjectCommand(object(bucket, hash)), {
    abortSignal: AbortSignal.timeout(120000),
  })
  if (!(Body instanceof Readable)) throw new Error('Missing object body')
  try {
    if (ContentLength !== undefined && ContentLength > transferLimit) throw new Error('Oversized object')
    const checksum = createHash('sha256')
    let size = 0
    for await (const chunk of Body) {
      size += chunk.length
      if (size > transferLimit) throw new Error('Oversized object')
      checksum.update(chunk)
      if (output !== undefined) writeFileSync(output, chunk)
    }
    if ((ContentLength !== undefined && size !== ContentLength) || checksum.digest('hex') !== hash)
      throw new Error('S3 archive checksum mismatch')
    return size
  } finally {
    Body.destroy()
  }
}

export async function uploadBackup(config: string, source: string, key: Uint8Array) {
  const stat = lstatSync(source)
  if (!stat.isFile() || stat.size > transferLimit) throw new RangeError('Choose a snapshot up to 4 GiB')
  const scratch = mkdtempSync(join(tmpdir(), 'memrova-upload-'))
  try {
    // Rotation may remove or replace the original during transfer. Only the
    // private copy verified below can be signed and uploaded.
    const staged = join(scratch, 'snapshot.mrv')
    copyFileSync(source, staged, constants.COPYFILE_EXCL)
    const { bytes, sha256 } = describeFile(staged)
    if (bytes > transferLimit) throw new Error('Oversized object')
    verifyBackup(staged, key)
    const { client, bucket } = destination(config)
    try {
      let created = true
      const body = createReadStream(staged)
      try {
        await client.send(
          new PutObjectCommand({
            ...object(bucket, sha256),
            IfNoneMatch: '*',
            Body: body,
            ContentLength: bytes,
            ContentType: 'application/octet-stream',
            ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
          }),
          { abortSignal: AbortSignal.timeout(120000) },
        )
      } catch (error) {
        if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 412) throw error
        created = false
      } finally {
        body.destroy()
      }
      // A successful PUT, an ETag or an existing key alone is insufficient.
      await fetchArchive(client, bucket, sha256)
      return { sha256, bytes, created, verified: true }
    } finally {
      client.destroy()
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function downloadBackup(config: string, target: string, key: Uint8Array, sha256: string) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new RangeError('Expected a lowercase SHA-256 digest')
  if (lstatSync(target, { throwIfNoEntry: false })) throw new RangeError('Choose a fresh archive path')
  const { client, bucket } = destination(config)
  const parent = dirname(target)
  try {
    const scratch = mkdtempSync(join(parent, '.memrova-download-'))
    try {
      const staged = join(scratch, 'snapshot.mrv')
      const output = openSync(staged, 'wx', 0o600)
      let bytes
      try {
        bytes = await fetchArchive(client, bucket, sha256, output)
        fsyncSync(output)
      } finally {
        closeSync(output)
      }
      verifyBackup(staged, key)
      linkSync(staged, target)
      syncDirectory(parent)
      return { sha256, bytes, verified: true }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  } finally {
    client.destroy()
  }
}
