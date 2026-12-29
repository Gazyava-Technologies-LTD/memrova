import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { cache } from '../dist/apps/daemon/cache.js'
import { syncWithRequests } from '../dist/apps/daemon/requested-sync.js'
import { Client } from '../dist/packages/sdk/index.js'

const { chromium } = createRequire(new URL('../apps/web/package.json', import.meta.url))('playwright')
const home = await mkdtemp(join(tmpdir(), 'memrova-device-ui-'))
const password = randomUUID()
let now = Date.now()
let app
let browser
try {
  await setup(home, password)
  const server = await start({ home, web: true, clock: () => now }, '127.0.0.1', 0)
  app = server.app
  const guest = new Client(server.url)
  const owner = await guest.login(password)
  const grant = await guest.claim('Fixture workstation', (await owner.issuePairing()).code)
  const device = new Client(server.url, grant.token)
  await owner.createProject('sample')
  await device.bindProject({ project_id: 'sample', profile: 'fixture', root_hash: '1'.repeat(64) })
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
    args: ['--no-sandbox'],
  })
  const errors = []
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(7500)
  await page.goto(server.url)
  await page.getByLabel('Owner password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Devices').click()
  await button('Check request').click()
  await page.getByText('No sync requested.').waitFor()
  await button('Request sync').click()
  await page.getByText(/Waiting for the active project/).waitFor()
  assert.equal(await button('Request sync').isDisabled(), true)
  const db = cache(join(home, 'client'))
  try {
    await syncWithRequests(db, 'project:sample', device)
  } finally {
    db.close()
  }
  await page.getByText(/Daemon confirmed.*project:sample/).waitFor()
  assert.equal((await owner.getSyncRequest(grant.id)).state, 'acknowledged')
  await button('Change language').click()
  await page.getByText(/Служба подтвердила/).waitFor()
  if (process.env.PANEL_DEVICE_SCREENSHOT)
    await page.screenshot({ path: process.env.PANEL_DEVICE_SCREENSHOT })
  await button('Запросить синхронизацию').click()
  await page.getByText(/Ожидаем ответ/).waitFor()
  now += 300000
  await page.getByText(/Срок истёк без подтверждения/).waitFor()
  await page.setViewportSize({ width: 360, height: 800 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(errors, [])
  console.log('Device requests, acknowledgement, RU/EN and expiry passed in Chromium.')
} finally {
  await browser?.close()
  await app?.close()
  await rm(home, { recursive: true, force: true })
}
