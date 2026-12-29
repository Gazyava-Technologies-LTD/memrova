import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { migrate, file } from '../dist/packages/database/index.js'
import { Client } from '../dist/packages/sdk/index.js'

const { chromium } = createRequire(new URL('../apps/web/package.json', import.meta.url))('playwright')
const home = await mkdtemp(join(tmpdir(), 'memrova-storage-ui-'))
const password = randomUUID()
const stream = 'project:storage-fixture'
let today = Date.parse('2026-03-02T12:00:00Z')
const config = { home, web: true, clock: () => today }
let app
let browser

try {
  await setup(home, password)
  migrate(home, ['storage-fixture'])
  const first = await start(config, '127.0.0.1', 0)
  app = first.app
  const anonymous = new Client(first.url)
  const owner = await anonymous.login(password)
  const grant = await anonymous.claim('storage-fixture', (await owner.issuePairing()).code)
  const device = new Client(first.url, grant.token)
  await assert.rejects(() => device.getAnalytics(stream), { statusCode: 403 })
  const { epoch, barrier } = await device.pull({ stream })
  const id = createHash('sha256').update('synthetic-storage-browser-message').digest('hex')
  const pushed = await device.push({
    stream,
    epoch,
    barrier,
    operations: [
      {
        op_id: randomUUID(),
        entity_id: id,
        base_rev: null,
        type: 'message.put',
        payload: {
          id,
          native_key: id,
          conversation_id: id,
          native_id: id,
          profile: 'fixture',
          seq: 1,
          source: 'fixture',
          role: 'user',
          kind: 'text',
          origin_type: 'export',
          branch: 'main',
          occurred_at: new Date(today).toISOString(),
          redacted_text: 'Synthetic storage measurement',
        },
      },
    ],
  })
  assert.equal(pushed.results[0].outcome, 'applied')
  await app.close()
  app = undefined
  const saved = await readFile(file(home, 'storage-fixture') + '.storage-history.json', 'utf8')
  assert.equal(JSON.parse(saved).samples.length, 1)
  assert(!saved.includes('Synthetic storage measurement'))
  assert(!saved.includes(home))

  today = Date.parse('2026-03-04T12:00:00Z')
  const server = await start(config, '127.0.0.1', 0)
  app = server.app
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(7500)
  await page.goto(server.url)
  await page.getByLabel('Owner password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'storage-fixture', exact: true }).click()
  await page.getByRole('button', { name: 'Analytics', exact: true }).click()
  const heading = page.getByRole('heading', { name: 'Database size over time' })
  await heading.waitFor()
  const chart = page.locator('.storage-chart')
  assert.equal(await chart.locator('.storage-chart-bar').count(), 2)
  assert.equal(await chart.locator('.storage-chart-gap').count(), 28)
  const table = chart.getByRole('table', { name: 'Daily database size measurements' })
  assert.equal(await table.isVisible(), false)
  const summary = chart.getByText('Daily measurements table', { exact: true })
  await summary.focus()
  await page.keyboard.press('Enter')
  assert.equal(await table.getByRole('row').count(), 31)
  await table.getByRole('row', { name: 'Mar 3, 2026 No data' }).waitFor()
  assert.match(await table.getByRole('row', { name: /Mar 2, 2026/ }).innerText(), /\d/)
  assert.notEqual(
    await table
      .getByRole('row', { name: /Mar 2, 2026/ })
      .getByRole('cell')
      .innerText(),
    'No data',
  )

  await page.getByRole('button', { name: 'Global', exact: true }).click()
  await chart.locator('.storage-chart-bar').waitFor()
  assert.equal(await chart.locator('.storage-chart-bar').count(), 1)
  await page.getByRole('button', { name: 'storage-fixture', exact: true }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Language', { exact: true }).selectOption('ru')
  await page.getByRole('button', { name: 'Аналитика', exact: true }).click()
  await page.getByRole('heading', { name: 'Размер базы данных по дням' }).waitFor()
  for (const width of [1440, 768, 360]) {
    await page.setViewportSize({ width, height: 800 })
    if (width === 1440 && process.env.PANEL_STORAGE_SCREENSHOT)
      await page.screenshot({ path: process.env.PANEL_STORAGE_SCREENSHOT, fullPage: true })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow at ' + width,
    )
  }
  await chart.getByText('Таблица замеров по дням', { exact: true }).click()
  await chart.getByRole('columnheader', { name: 'Размер (байты)' }).waitFor()
  assert.equal(await chart.getByRole('cell', { name: 'Нет данных' }).count(), 28)
  assert.deepEqual(errors, [])
  console.log('Database storage history passed in Chromium across scopes, languages and viewport sizes.')
} finally {
  await browser?.close()
  await app?.close()
  await rm(home, { recursive: true, force: true })
}
