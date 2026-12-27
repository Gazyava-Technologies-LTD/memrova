import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { Client } from '../dist/packages/sdk/index.js'

const { chromium } = createRequire(new URL('../apps/web/package.json', import.meta.url))('playwright')
const home = await mkdtemp(join(tmpdir(), 'memrova-appearance-ui-'))
const password = randomUUID()
const errors = []
let app
let browser
try {
  await setup(home, password)
  const server = await start({ home, web: true }, '127.0.0.1', 0)
  app = server.app
  const owner = await new Client(server.url).login(password)
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
    args: ['--no-sandbox'],
  })
  const panel = async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(7500)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(server.url)
    await page.getByLabel('Owner password').fill(password)
    const received = page.waitForResponse('**/v1/appearance')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    assert.equal((await received).status(), 200)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    return page
  }
  const change = async (page, label, value, status = 200) => {
    const saved = page.waitForResponse(
      (response) => response.url().endsWith('/v1/appearance') && response.request().method() === 'POST',
    )
    await page.getByLabel(label, { exact: true }).selectOption(value)
    assert.equal((await saved).status(), status)
  }
  const a = await panel()
  await a.getByText('Changes will sync across your devices.').waitFor()
  await change(a, 'Interface font', 'mono')
  await change(a, 'Text size', '125')
  await change(a, 'Density', 'compact')
  await change(a, 'Accent', 'mint')
  await a.getByRole('button', { name: 'Light example', exact: true }).click()
  await a.getByRole('button', { name: 'Apply theme', exact: true }).click()
  await a.getByText('Synced across devices.').waitFor()
  const b = await panel()
  await b.getByText('Synced across devices.').waitFor()
  await b.waitForFunction(() => document.documentElement.dataset.theme === 'custom')
  const root = b.locator('html')
  assert.equal(await root.getAttribute('data-font'), 'mono')
  assert.equal(await root.getAttribute('data-density'), 'compact')
  assert.equal(await root.getAttribute('data-accent'), 'mint')
  assert.equal(await root.evaluate((el) => getComputedStyle(el).fontSize), '17.5px')
  assert.equal(await root.evaluate((el) => el.style.getPropertyValue('--accent')), '#155d50')
  for (const width of [1440, 768, 360]) {
    await b.setViewportSize({ width, height: 800 })
    assert.ok(
      await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow at ' + width,
    )
  }
  await b.context().setOffline(true)
  await b.getByLabel('Text size', { exact: true }).selectOption('90')
  await b.getByText(/Sync unavailable/).waitFor()
  await change(a, 'Interface font', 'system')
  const reconnect = b.waitForResponse('**/v1/appearance')
  await b.context().setOffline(false)
  assert.equal((await reconnect).status(), 409)
  await b.getByText(/Appearance changed on another device/).waitFor()
  assert.equal((await owner.getAppearance()).settings.scale, 125)
  await b.getByRole('button', { name: 'Use server settings' }).click()
  await b.getByText('Synced across devices.').waitFor()
  assert.equal(await root.getAttribute('data-font'), 'system')
  assert.equal(await b.getByLabel('Text size').inputValue(), '125')

  await b.context().setOffline(true)
  await b.getByLabel('Text size', { exact: true }).selectOption('110')
  await change(a, 'Density', 'comfortable')
  await b.context().setOffline(false)
  await b.getByRole('button', { name: 'Replace with this appearance' }).click()
  await b.getByText('Synced across devices.').waitFor()
  assert.equal((await owner.getAppearance()).settings.scale, 110)
  await a.evaluate(() => window.dispatchEvent(new Event('focus')))
  await a.waitForFunction(() => document.documentElement.dataset.density === 'compact')
  await change(a, 'Language', 'ru')
  await b.evaluate(() => window.dispatchEvent(new Event('focus')))
  await b.getByText('Синхронизировано между устройствами.').waitFor()
  await b.getByRole('button', { name: 'Сбросить внешний вид', exact: true }).click()
  await b.getByText('Синхронизировано между устройствами.').waitFor()
  assert.deepEqual((await owner.getAppearance()).settings, {
    language: 'ru',
    theme: 'dark',
    density: 'comfortable',
    accent: 'violet',
    scale: 100,
    font: 'inter',
  })
  assert.deepEqual(errors, [])
  console.log(
    'Owner appearance passed in two isolated Chromium contexts, including offline conflicts and reset.',
  )
} finally {
  await browser?.close()
  await app?.close()
  await rm(home, { recursive: true, force: true })
}
