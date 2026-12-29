import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { administerWeb } from '../dist/apps/server/access.js'
import { start } from '../dist/apps/server/index.js'
import { engine, launchBrowser } from './browser.mjs'

const home = await mkdtemp(join(tmpdir(), 'memrova-browser-login-'))
const password = randomUUID()
const tls = process.argv.includes('--https')
  ? { cert: join(tmpdir(), 'server.crt'), key: join(tmpdir(), 'server.key') }
  : undefined
let server, browser
try {
  await setup(home, password)
  const link = tls && (await administerWeb(home, password, 'login-link'))
  server = await start({ home, web: true, tls }, '127.0.0.1', 0)
  assert.equal(new URL(server.url).protocol, tls ? 'https:' : 'http:')
  browser = await launchBrowser()
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: tls ? 'allow' : 'block' })
  page.setDefaultTimeout(7500)
  const requests = []
  page.on('request', (req) => requests.push(new URL(req.url()).pathname))
  await page.goto(server.url)
  const signIn = async () => {
    await page.getByLabel('Owner password').fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  }
  const notice = page.getByRole('alert').getByText(/trusted HTTPS/)
  // A controlling service worker can bypass Playwright's route interception.
  // Keep the synthetic response separate from the real PWA session.
  if (!tls) {
    // Simulate a successful login whose cookie was not retained or returned.
    await page.route('**/v1/web/login', (route) => route.fulfill({ json: { csrf: randomUUID() } }), {
      times: 1,
    })
    await signIn()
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
  } else {
    await page.waitForFunction(() => window.isSecureContext && !!navigator.serviceWorker?.controller)
  }
  const validated = page.waitForResponse('**/v1/capabilities')
  await signIn()
  const result = await validated
  if (!tls && engine === 'webkit' && result.status() === 401) {
    await notice.waitFor()
    assert(!requests.includes('/v1/projects'))
    console.log('Loopback HTTP did not establish the secure session. Guidance displayed in both languages.')
  } else {
    assert.equal(result.status(), 200)
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    assert(
      (await page.context().cookies()).some(
        (c) => c.name === '__Host-memrova' && c.secure && c.httpOnly && c.sameSite === 'Strict',
      ),
    )
    console.log(
      tls
        ? 'WebKit password sign-in with an active service worker passed.'
        : 'Loopback sign-in and recovery from missing cookies passed.',
    )
  }
  if (link) {
    const cachedPaths = await page.evaluate(async () => {
      const shell = (await caches.keys()).find((name) => name.startsWith('memrova-shell-'))
      if (!shell) return []
      return (await (await caches.open(shell)).keys()).map((request) => new URL(request.url).pathname)
    })
    assert(cachedPaths.includes('/') && cachedPaths.some((path) => path.startsWith('/assets/')))
    assert(!cachedPaths.some((path) => path.startsWith('/v1/')))
    // The local recovery link uses the same browser entry as a bot-issued ticket.
    for (const expected of [200, 401]) {
      const tab = await browser.newPage({ locale: 'en-US', viewport: { width: 360, height: 800 } })
      tab.setDefaultTimeout(7500)
      const calls = []
      tab.on('request', (req) => calls.push(new URL(req.url()).pathname))
      await tab.goto(server.url)
      await tab.getByLabel('Owner password').waitFor()
      await tab.evaluate(
        (ticket) => (location.hash = new URLSearchParams({ login: ticket }).toString()),
        link.ticket,
      )
      const redeem = tab.getByRole('button', { name: 'Redeem sign-in link' })
      await redeem.waitFor()
      assert(!new URL(tab.url()).hash)
      assert(!calls.includes('/v1/web/login'))
      const response = tab.waitForResponse('**/v1/web/login')
      await redeem.click()
      assert.equal((await response).status(), expected)
      if (expected === 200) {
        await tab.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
      } else {
        await tab
          .getByRole('alert')
          .getByText(/sign-in attempt was declined/)
          .waitFor()
        assert(!calls.includes('/v1/projects'))
        assert.equal((await tab.context().cookies()).filter((c) => c.name === '__Host-memrova').length, 0)
      }
      await tab.close()
    }
    console.log('Trusted HTTPS, explicit link confirmation and refusal after redemption passed.')
  }
} finally {
  await browser?.close()
  await server?.app.close()
  await rm(home, { recursive: true, force: true })
}
