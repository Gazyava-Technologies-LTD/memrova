import { it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { request } from 'node:https'
import { setup } from '../apps/server/auth.js'
import { start, createServer } from '../apps/server/index.js'
import { Client } from '../packages/sdk/index.js'
import { pair, device } from '../apps/daemon/device.js'

const home = mkdtempSync(join(tmpdir(), 'memrova-server-'))
const password = randomUUID()
afterEach(() => rmSync(home, { recursive: true, force: true }))
it('pairs two devices over HTTP, negotiates protocol, expires codes and closes revoked SSE connections', async () => {
  expect(() => createServer({ home })).toThrow('Owner setup required')
  await expect(start({ home }, '0.0.0.0', 0)).rejects.toThrow('TLS')
  expect(() => new Client('http://example.org')).toThrow('HTTPS')
  expect(await setup(home, password)).toEqual({ created: true })
  expect(await setup(home, randomUUID())).toEqual({ created: false })
  let now = Date.now()
  const { url, app } = await start({ home, clock: () => now }, '127.0.0.1', 0)
  try {
    const anon = new Client(url)
    expect(await (await fetch(url + '/health')).json()).toEqual({ ok: true })
    await expect(anon.login(randomUUID())).rejects.toMatchObject({ statusCode: 401 })
    const admin = await anon.login(password)
    const issue = async () => String((await admin.request('/v1/pairings', {})).code)
    const expired = await issue()
    now += 300000
    await expect(anon.claim('A', expired)).rejects.toMatchObject({ statusCode: 401 })
    const invalid = await issue()
    for (let n = 0; n < 5; n++)
      await expect(anon.claim('A', invalid.slice(0, 17) + 'x'.repeat(32))).rejects.toMatchObject({
        statusCode: 401,
      })
    await expect(anon.claim('A', invalid)).rejects.toMatchObject({ statusCode: 401 })
    const code = await issue()
    const results = await Promise.allSettled([anon.claim('A', code), anon.claim('A', code)])
    expect(results.filter((x) => x.status === 'rejected')).toHaveLength(1)
    const grant = results.find((x) => x.status === 'fulfilled')!.value
    const a = new Client(url, grant.token)
    await expect(a.request('/v1/pairings', {})).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      a.request('/v1/capabilities', undefined, 'GET', { 'x-memrova-protocol': '9' }),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await a.capabilities()).toMatchObject({ protocol: '1' })
    const dir = join(home, 'synthetic')
    const store = new Map<string, string>()
    const vault = async (_url: string, key: string) => ({
      getPassword: async () => store.get(key) ?? null,
      setPassword: async (s: string) => {
        store.set(key, s)
      },
    })
    await expect(
      pair(dir, anon, 'B', issue, async () => {
        throw Error('locked')
      }),
    ).rejects.toThrow('locked')
    const b = await pair(dir, anon, 'B', issue, vault)
    expect((await pair(dir, anon, 'B', issue, vault)).created).toBe(false)
    expect(readFileSync(join(dir, 'device.json'), 'utf8')).not.toContain(store.get(b.id))
    const list = await admin.request('/v1/devices')
    expect(list).toHaveLength(2)
    expect(list[0]).not.toHaveProperty('digest')
    const stream = await fetch(url + '/v1/events', {
      headers: { authorization: 'Bearer ' + grant.token, 'x-memrova-protocol': '1' },
    })
    const reader = stream.body!.getReader()
    expect((await reader.read()).done).toBe(false)
    await admin.request('/v1/devices/' + grant.id + '/revoke', {})
    expect((await reader.read()).done).toBe(true)
    await expect(a.capabilities()).rejects.toMatchObject({ statusCode: 401 })
    expect(await (await device(dir, vault)).capabilities()).toMatchObject({ protocol: '1' })
    now += 900000
    await expect(admin.request('/v1/devices')).rejects.toMatchObject({ statusCode: 401 })
  } finally {
    await app.close()
  }
}, 15000)

it('re-pairs a revoked device explicitly without replacing a working grant or its offline data', async () => {
  await setup(home, password)
  const { url, app } = await start({ home }, '127.0.0.1', 0)
  try {
    const client = new Client(url)
    const owner = await client.login(password)
    const dir = join(home, 'restored-device')
    const store = new Map<string, string>()
    const vault = async (_url: string, key: string) => ({
      getPassword: async () => store.get(key) ?? null,
      setPassword: async (s: string) => {
        store.set(key, s)
      },
    })
    let codes = 0
    const issue = async () => {
      codes++
      return (await owner.issuePairing()).code
    }
    const prior = await pair(dir, client, 'B', issue, vault)
    const settings = join(dir, 'device.json')
    const previous = readFileSync(settings)
    const data = join(dir, 'cache.db')
    writeFileSync(data, 'offline data')
    await expect(pair(dir, client, 'B', issue, vault, true)).rejects.toThrow('still active')
    await owner.revokeDevice(prior.id)
    await expect(pair(dir, client, 'B', issue, vault)).rejects.toMatchObject({ statusCode: 401 })
    await expect(pair(dir, new Client('http://127.0.0.1:1'), 'B', issue, vault, true)).rejects.toThrow(
      'another server',
    )
    expect(codes).toBe(1)
    await expect(pair(dir, client, 'B', async () => 'invalid', vault, true)).rejects.toThrow()
    expect(readFileSync(settings)).toEqual(previous)
    const next = await pair(dir, client, 'B', issue, vault, true)
    expect(next.id).not.toBe(prior.id)
    expect(await (await device(dir, vault)).capabilities()).toMatchObject({ protocol: '1' })
    expect(readFileSync(data, 'utf8')).toBe('offline data')
    expect(readFileSync(settings, 'utf8')).not.toContain(store.get(next.id))
  } finally {
    await app.close()
  }
}, 15000)

it('serves HTTPS with explicit trust, rejecting an untrusted certificate', async () => {
  await setup(home, password)
  const cert = join(home, 'cert.pem'),
    key = join(home, 'key.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  const { app, url } = await start({ home, tls: { cert, key } }, '127.0.0.1', 0)
  try {
    await expect(fetch(url + '/health')).rejects.toThrow()
    const response = await new Promise<number | undefined>((resolve, reject) =>
      request(url + '/health', { ca: readFileSync(cert) }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
        .on('error', reject)
        .end(),
    )
    expect(response).toBe(200)
  } finally {
    await app.close()
  }
}, 15000)
