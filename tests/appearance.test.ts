import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setup } from '../apps/server/auth.js'
import { start } from '../apps/server/index.js'
import { themeExamples } from '../packages/core/theme.js'
import { Client } from '../packages/sdk/index.js'

it('isolates owner appearance, validates all values, and preserves the winning revision across restarts', async () => {
  const home = mkdtempSync(join(tmpdir(), 'memrova-appearance-'))
  const password = randomUUID()
  let server: Awaited<ReturnType<typeof start>> | undefined
  try {
    await setup(home, password)
    server = await start({ home }, '127.0.0.1', 0)
    const guest = new Client(server.url)
    const a = await guest.login(password)
    const b = await guest.login(password)
    const device = new Client(
      server.url,
      (await guest.claim('appearance fixture', (await a.issuePairing()).code)).token,
    )
    const route = '/v1/appearance'
    const settings = {
      language: 'ru',
      theme: 'dark',
      accent: 'mint',
      density: 'compact',
      font: 'mono',
      scale: 110,
      customTheme: themeExamples.dark,
    } as const
    const initial = { revision: 0, settings }
    await expect(guest.request(route)).rejects.toMatchObject({ statusCode: 401 })
    await expect(device.request(route)).rejects.toMatchObject({ statusCode: 403 })
    await expect(device.request(route, initial)).rejects.toMatchObject({ statusCode: 403 })
    expect(await a.getAppearance()).toEqual({ revision: 0, settings: null })
    for (const bad of [
      { font: 'url(https://example.invalid)' },
      { accent: 'other' },
      { language: 'x' },
      { density: 'x' },
      { scale: 0 },
      { scale: 1e9 },
      { extra: 'text' },
      { customTheme: { text: '#000' } },
      { customTheme: { ...themeExamples.dark, background: '#f7f8fb' } },
      { customTheme: { ...themeExamples.light, accent: 'url(example.invalid)' } },
      { customTheme: { ...themeExamples.light, extra: '#000' } },
    ]) {
      await expect(
        a.request(route, { revision: 0, settings: { ...settings, ...bad } }),
      ).rejects.toMatchObject({ statusCode: 400 })
    }
    const saved = await a.saveAppearance(initial)
    expect(saved).toEqual({ revision: 1, settings })
    expect(await b.getAppearance()).toEqual(saved)
    expect(await b.saveAppearance(initial)).toEqual(saved)
    await expect(
      b.saveAppearance({ revision: 0, settings: { ...settings, scale: 90 } }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'appearance_changed' })
    const changed = await b.saveAppearance({
      revision: 1,
      settings: { ...settings, customTheme: undefined, theme: 'light' },
    })
    expect(changed.revision).toBe(2)
    expect(changed.settings).not.toHaveProperty('customTheme')
    await server.app.close()
    server = await start({ home }, '127.0.0.1', 0)
    expect(await (await new Client(server.url).login(password)).getAppearance()).toEqual(changed)
  } finally {
    await server?.app.close()
    rmSync(home, { recursive: true, force: true })
  }
})
