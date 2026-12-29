import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createBackup, createDeletionJournal, restoreBackup } from '../packages/backup/index.js'
import { digest } from '../packages/backup/files.js'
import { downloadBackup, uploadBackup, transferLimit } from '../packages/backup/s3.js'
import { migrate, status } from '../packages/database/index.js'

let root: string, server: ReturnType<typeof createServer>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'memrova-s3-'))
  vi.stubEnv('AWS_CONFIG_FILE', join(root, 'empty'))
  vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', join(root, 'empty'))
})
afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((done) => server.close(() => done()))
  vi.unstubAllEnvs()
  rmSync(root, { force: true, recursive: true })
})

async function endpoint() {
  const calls: string[] = []
  const bodies: Buffer[] = []
  const headers: Record<string, string | string[] | undefined>[] = []
  const store = {
    value: undefined as Buffer | undefined,
    over: false,
    denied: false,
    corrupt: false,
    stalled: false,
  }
  server = createServer(async (req, res) => {
    calls.push(req.method + ' ' + req.url?.split('?')[0])
    headers.push(req.headers)
    if (req.method === 'PUT') {
      const body: Buffer[] = []
      for await (const chunk of req) body.push(chunk)
      bodies.push(Buffer.concat(body))
      if (store.denied) return res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>')
      if (store.value) return res.writeHead(412).end('<Error><Code>PreconditionFailed</Code></Error>')
      store.value = bodies.at(-1)
      return res.writeHead(200).end()
    }
    if (!store.value) return res.writeHead(404).end()
    if (store.stalled) {
      res.write('prefix')
      return
    }
    if (store.over) return res.writeHead(200, { 'Content-Length': transferLimit + 1 }).end()
    res.end(store.corrupt ? Buffer.from('bad') : store.value)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing local S3 fixture')
  const config = join(root, 'config.json')
  const settings = {
    endpoint: 'http://127.0.0.1:' + address.port,
    bucket: 'fixture',
    region: 'us-east-1',
    accessKeyId: 'fixture-client',
    secretAccessKey: 'fixture-only',
  }
  writeFileSync(config, JSON.stringify(settings), { mode: 0o600 })
  return { calls, bodies, headers, store, config, settings }
}

async function fixture() {
  const service = await endpoint()
  const archive = join(root, 'snapshot.mrv')
  const target = join(root, 'copy.mrv')
  const key = randomBytes(32)
  const home = join(root, 'home')
  const journal = join(root, 'journal.mrv')
  migrate(home, ['project-a', 'project-b'])
  createBackup(home, archive, key)
  createDeletionJournal(home, journal, key)
  const sealed = readFileSync(archive)
  const sha256 = digest(sealed)
  return { ...service, archive, key, journal, sealed, sha256, target }
}

it('conditionally stores only the verified ciphertext, reads it back and restores a downloaded copy', async () => {
  const { calls, bodies, headers, config, archive, key, journal, sealed, sha256, target } = await fixture()
  const path = '/fixture/memrova/v1/' + sha256 + '.mrv'
  expect(await uploadBackup(config, archive, key)).toEqual({
    sha256,
    bytes: sealed.length,
    verified: true,
    created: true,
  })
  expect(calls).toEqual(['PUT ' + path, 'GET ' + path])
  expect(headers[0].authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=fixture-client\//)
  expect(headers[0]['if-none-match']).toBe('*')
  expect(headers[0]['x-amz-checksum-sha256']).toBe(Buffer.from(sha256, 'hex').toString('base64'))
  expect(bodies[0].equals(sealed)).toBe(true)
  expect(await uploadBackup(config, archive, key)).toMatchObject({ sha256, created: false, verified: true })
  expect(await downloadBackup(config, target, key, sha256)).toEqual({
    sha256,
    bytes: sealed.length,
    verified: true,
  })
  expect(calls).toEqual(['PUT ' + path, 'GET ' + path, 'PUT ' + path, 'GET ' + path, 'GET ' + path])
  const restored = join(root, 'fresh')
  restoreBackup(target, restored, key, journal)
  expect(status(restored).databases).toHaveLength(3)
  await expect(downloadBackup(config, target, key, sha256)).rejects.toThrow('fresh')
  expect(readFileSync(target).equals(sealed)).toBe(true)
  expect(calls).toHaveLength(5)
}, 15_000)

it('rejects invalid archives, configuration and receipts before any request', async () => {
  const { calls, config, archive, key, journal, settings, target } = await fixture()
  await expect(uploadBackup(config, archive, randomBytes(32))).rejects.toThrow('authentication')
  await expect(uploadBackup(config, journal, key)).rejects.toThrow()
  await expect(uploadBackup(config, config, key)).rejects.toThrow('Unsupported')
  await expect(downloadBackup(config, target, key, '../fake')).rejects.toThrow('digest')
  if (process.getuid) {
    chmodSync(config, 0o644)
    await expect(uploadBackup(config, archive, key)).rejects.toThrow('private')
    chmodSync(config, 0o600)
  }
  for (const change of [
    { endpoint: 'http://example.invalid' },
    { endpoint: 'https://user:pw@example.invalid' },
    { endpoint: settings.endpoint + '/nested' },
    { endpoint: settings.endpoint + '?token=sample' },
    { bucket: '../other' },
    { secretAccessKey: undefined },
    { extra: 'unexpected' },
  ]) {
    writeFileSync(config, JSON.stringify({ ...settings, ...change }))
    await expect(uploadBackup(config, archive, key)).rejects.toThrow('configuration')
  }
  expect(calls).toHaveLength(0)
})

it('refuses success on denied writes, corrupted readbacks, wrong keys and oversized downloads', async () => {
  const { calls, config, archive, key, target, store, sha256 } = await fixture()
  store.denied = true
  await expect(uploadBackup(config, archive, key)).rejects.toMatchObject({
    $metadata: { httpStatusCode: 403 },
  })
  expect(calls).toHaveLength(1)
  store.denied = false
  store.corrupt = true
  await expect(uploadBackup(config, archive, key)).rejects.toThrow('checksum')
  await expect(uploadBackup(config, archive, key)).rejects.toThrow('checksum')
  await expect(downloadBackup(config, target, key, sha256)).rejects.toThrow('checksum')
  store.corrupt = false
  await expect(downloadBackup(config, target, randomBytes(32), sha256)).rejects.toThrow('authentication')
  store.over = true
  await expect(downloadBackup(config, target, key, sha256)).rejects.toThrow('Oversized')
  expect(existsSync(target)).toBe(false)
})

it('cancels a remote read that stalls after returning headers', async () => {
  const { config, store, calls } = await endpoint()
  const key = randomBytes(32)
  const target = join(root, 'stalled.mrv')
  store.value = Buffer.from('prefix followed by a missing suffix')
  const sha256 = digest(store.value)
  store.stalled = true
  const limit = AbortSignal.timeout.bind(AbortSignal)
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => limit(ms === 120000 ? 200 : ms))
  try {
    await expect(downloadBackup(config, target, key, sha256)).rejects.toThrow()
    expect(calls).toEqual(['GET /fixture/memrova/v1/' + sha256 + '.mrv'])
    expect(timeout).toHaveBeenCalledWith(120000)
    expect(existsSync(target)).toBe(false)
  } finally {
    timeout.mockRestore()
  }
}, 2000)
