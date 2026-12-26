import { lstatSync } from 'node:fs'
import { Readable } from 'node:stream'
import { S3Client, GetObjectCommand, PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3'
import { z } from 'zod'
import { archiveLimit } from './crypto.js'
import { digest, publish, read } from './files.js'
import { verifyBackup } from './server.js'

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

async function fetchArchive(client: S3Client, bucket: string, hash: string) {
  const { Body, ContentLength } = await client.send(new GetObjectCommand(object(bucket, hash)), {
    abortSignal: AbortSignal.timeout(120000),
  })
  if (!(Body instanceof Readable)) throw new Error('Missing object body')
  try {
    if (ContentLength !== undefined && ContentLength > archiveLimit) throw new Error('Oversized object')
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of Body) {
      size += chunk.length
      if (size > archiveLimit) throw new Error('Oversized object')
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks, size)
    if ((ContentLength !== undefined && size !== ContentLength) || digest(data) !== hash)
      throw new Error('S3 archive checksum mismatch')
    return data
  } finally {
    Body.destroy()
  }
}

export async function uploadBackup(config: string, source: string, key: Uint8Array) {
  // Pin the bytes before verification. An online rotation may replace a path.
  const data = read(source, archiveLimit)
  verifyBackup(data, key)
  const sha256 = digest(data)
  const { client, bucket } = destination(config)
  try {
    let created = true
    try {
      await client.send(
        new PutObjectCommand({
          ...object(bucket, sha256),
          IfNoneMatch: '*',
          Body: data,
          ContentType: 'application/octet-stream',
          ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
        }),
        { abortSignal: AbortSignal.timeout(120000) },
      )
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 412) throw error
      created = false
    }
    // A successful PUT, an ETag or an existing key alone is insufficient.
    await fetchArchive(client, bucket, sha256)
    return { sha256, bytes: data.length, created, verified: true }
  } finally {
    client.destroy()
  }
}

export async function downloadBackup(config: string, target: string, key: Uint8Array, sha256: string) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new RangeError('Expected a lowercase SHA-256 digest')
  if (lstatSync(target, { throwIfNoEntry: false })) throw new RangeError('Choose a fresh archive path')
  const { client, bucket } = destination(config)
  try {
    const data = await fetchArchive(client, bucket, sha256)
    verifyBackup(data, key)
    publish(target, data)
    return { sha256, bytes: data.length, verified: true }
  } finally {
    client.destroy()
  }
}
