import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { z } from 'zod'
import { directory } from '../../packages/database/index.js'
import { Client } from '../../packages/sdk/index.js'

type Keychain = { getPassword(): Promise<string | null>; setPassword(s: string): Promise<void> }
async function keychain(url: string, id: string): Promise<Keychain> {
  const { AsyncEntry } = await import('@napi-rs/keyring')
  return new AsyncEntry('memrova:' + url, id, { linux: { store: 'secret-service' } })
}
const config = z.strictObject({ url: z.string(), id: z.uuid() })
export function deviceConfig(home: string) {
  const path = join(home, 'device.json')
  return existsSync(path) ? config.parse(JSON.parse(readFileSync(path, 'utf8'))) : null
}
export async function device(home: string, store = keychain) {
  const settings = deviceConfig(home)
  if (!settings) throw new RangeError('Pair this device first')
  const token = await (await store(settings.url, settings.id)).getPassword()
  if (!token) throw new Error('Keychain unavailable')
  return new Client(settings.url, token)
}
export async function pair(
  home: string,
  client: Client,
  name: string,
  code: () => Promise<string>,
  store = keychain,
) {
  directory(home)
  const prior = deviceConfig(home)
  if (prior) {
    if (prior.url !== client.url) throw new RangeError('Device is already paired to another server')
    await (await device(home, store)).capabilities()
    return { ...prior, created: false }
  }
  // Fail before redeeming a code if the OS store cannot be read.
  await (await store(client.url, 'probe')).getPassword()
  const { id, token } = await client.claim(name, await code())
  const entry = await store(client.url, id)
  await entry.setPassword(token)
  if ((await entry.getPassword()) !== token) throw new Error('Keychain verification failed')
  const settings = { id, url: client.url }
  writeFileSync(join(home, 'device.json'), JSON.stringify(settings), { flag: 'wx', mode: 0o600 })
  return { ...settings, created: true }
}
