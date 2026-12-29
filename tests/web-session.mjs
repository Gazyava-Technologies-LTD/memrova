import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { engine, launchBrowser } from './browser.mjs'

const home = await mkdtemp(join(tmpdir(), 'memrova-browser-login-'))
const password = randomUUID()
let server, browser
try {
  await setup(home, password)
  server = await start({ home, web: true }, '127.0.0.1', 0)
  browser = await launchBrowser()
  const page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(7500)
  const requests = []
  page.on('request', (req) => requests.push(new URL(req.url()).pathname))
  await page.goto(server.url)
  // Simulate a successful login whose cookie was not retained or returned.
  await page.route('**/v1/web/login', (route) => route.fulfill({ json: { csrf: randomUUID() } }), {
    times: 1,
  })
  const signIn = async () => {
    await page.getByLabel('Owner password').fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  }
  await signIn()
  const notice = page.getByRole('alert').getByText(/trusted HTTPS/)
  await notice.waitFor()
  assert(!requests.includes('/v1/projects') && !requests.includes('/v1/appearance'))
  assert.equal(await page.getByText('Your session expired. Sign in again.').count(), 0)
  assert.equal(await page.getByLabel('Owner password').inputValue(), '')
  await page.getByRole('button', { name: 'Change language' }).click()
  await page
    .getByRole('alert')
    .getByText(/доверенным сертификатом/)
    .waitFor()
  await page.getByRole('button', { name: 'Сменить язык' }).click()
  const validated = page.waitForResponse('**/v1/capabilities')
  await signIn()
  const result = await validated
  if (engine === 'webkit' && result.status() === 401) {
    await notice.waitFor()
    assert(!requests.includes('/v1/projects'))
    console.log('Loopback HTTP did not establish the secure session. Guidance displayed in both languages.')
  } else {
    assert.equal(result.status(), 200)
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    assert(
      (await page.context().cookies()).some((c) => c.name === '__Host-memrova' && c.secure && c.httpOnly),
    )
    console.log('Loopback sign-in and recovery from missing cookies passed.')
  }
} finally {
  await browser?.close()
  await server?.app.close()
  await rm(home, { recursive: true, force: true })
}
