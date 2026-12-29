import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { previewDemo } from '../apps/web/demo.mjs'

const { chromium } = createRequire(new URL('../apps/web/package.json', import.meta.url))('playwright')
const preview = await previewDemo(0)
let browser
try {
  assert.equal(new URL(preview.url).hostname, '127.0.0.1')
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium' })
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: process.env.DEMO_OVERVIEW ? 1.5 : 1,
    locale: 'en-US',
  })
  const failures = []
  page.on('pageerror', (err) => failures.push(err.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (
      url.origin !== new URL(preview.url).origin ||
      url.pathname.startsWith('/v1/') ||
      req.method() !== 'GET'
    )
      failures.push(url.pathname)
  })
  await page.goto(preview.url)
  await page.getByText('Finish workspace export').waitFor({ timeout: 8000 })
  assert.equal(await page.locator('input[type=password]').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Exit demo' }).count(), 0)
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
  if (process.env.DEMO_OVERVIEW) await page.screenshot({ path: process.env.DEMO_OVERVIEW })
  await page.getByRole('button', { name: 'Analytics', exact: true }).click()
  await page.getByRole('button', { name: 'atlas', exact: true }).first().click()
  await page.getByRole('button', { name: /Open source demo-original/ }).click()
  await page.getByRole('article', { name: 'Message demo-original' }).waitFor()
  await page.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  await page.getByRole('button', { name: /Select node Export workspace history as JSONL/ }).click()
  await page.getByRole('button', { name: 'Open relationship evidence demo-implementation' }).click()
  await page.getByRole('dialog', { name: 'Source message' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Change language' }).click()
  await page.getByRole('button', { name: 'Сменить язык' }).waitFor()
  await page.setViewportSize({ width: 360, height: 800 })
  await page.getByRole('button', { name: /Выбрать узел Export workspace history as JSONL/ }).click()
  await page.getByRole('button', { name: 'Открыть доказательство связи demo-implementation' }).click()
  await page.getByRole('dialog', { name: 'Исходное сообщение' }).waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(failures, [])
  assert.equal((await fetch(new URL('/v1/web/mode', preview.url))).status, 404)
  assert.equal((await fetch(new URL('/health', preview.url))).status, 404)
  console.log(
    'Standalone demo opened in Chromium, navigated to evidence in two views, switched languages and made no API requests.',
  )
} finally {
  await browser?.close()
  await preview.close()
}
