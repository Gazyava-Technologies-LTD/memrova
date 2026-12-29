// Serve two builds on one loopback origin. The second release changes HTML without editing the worker.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempDisposableSync, readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchBrowser } from './browser.mjs'

const web = resolve('apps/web')
const { build } = createRequire(join(web, 'package.json'))('vite')
using next = mkdtempDisposableSync(join(tmpdir(), 'memrova-panel-update-'))
await build({
  root: web,
  logLevel: 'error',
  plugins: [
    {
      name: 'release-fixture',
      transformIndexHtml(html) {
        return html.replace('<title>Memrova</title>', '<title>Updated Memrova</title>')
      },
    },
  ],
  build: { outDir: next.path },
})

function files(root) {
  const paths = [
    'index.html',
    'memrova-sw.js',
    'memrova.svg',
    'memrova.webmanifest',
    ...readdirSync(join(root, 'assets')).map((f) => 'assets/' + f),
  ]
  return new Map(
    paths.map((name) => [name === 'index.html' ? '/' : '/' + name, readFileSync(join(root, name))]),
  )
}
const first = files(resolve('dist/apps/web/dist'))
const second = files(next.path)
assert.notDeepEqual(first.get('/'), second.get('/'))
assert.notDeepEqual(first.get('/memrova-sw.js'), second.get('/memrova-sw.js'))
let release = first
let unavailable
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  if (req.url === unavailable) return res.writeHead(503).end()
  const file = release.get(req.url)
  if (!file) return res.writeHead(404).end()
  res.setHeader(
    'Content-Type',
    req.url === '/'
      ? 'text/html'
      : req.url.endsWith('.js')
        ? 'text/javascript'
        : req.url.endsWith('.css')
          ? 'text/css'
          : req.url.endsWith('.svg')
            ? 'image/svg+xml'
            : 'application/manifest+json',
  )
  res.end(file)
})
const browser = await launchBrowser()
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  const context = await browser.newContext({ locale: 'en-US' })
  context.setDefaultTimeout(7500)
  const page = await context.newPage()
  await page.goto(url)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  const update = () =>
    page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready
      const original = reg.active
      await reg.update()
      const worker = reg.installing ?? reg.waiting ?? reg.active
      if (worker === original) return 'unchanged'
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Worker update timed out')), 5000)
        function check() {
          if (['activated', 'redundant'].includes(worker.state)) {
            clearTimeout(timer)
            resolve(worker.state)
          }
        }
        worker.addEventListener('statechange', check)
        check()
      })
    })
  async function offlineTitle() {
    await context.setOffline(true)
    const tab = await context.newPage()
    try {
      const result = await tab.goto(url)
      assert(result?.ok() && result.fromServiceWorker())
      await tab.getByRole('button', { name: 'Explore synthetic demo', exact: true }).waitFor()
      return await tab.title()
    } finally {
      await tab.close()
      await context.setOffline(false)
    }
  }
  assert.equal(await offlineTitle(), 'Memrova')
  const shellNames = () =>
    page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('memrova-shell-')))
  const original = await shellNames()
  assert.equal(original.length, 1)
  release = second
  for (const path of ['/', '/memrova.svg']) {
    unavailable = path
    assert.equal(await update(), 'redundant')
    assert.deepEqual(await shellNames(), original)
    assert.equal(await offlineTitle(), 'Memrova')
  }
  unavailable = undefined
  assert.equal(await update(), 'activated')
  assert.equal(await offlineTitle(), 'Updated Memrova')
  assert.equal(await update(), 'unchanged')
  assert.notDeepEqual(await shellNames(), original)
  const cachesAfter = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((k) => k.startsWith('memrova-shell-'))
    return Promise.all(
      names.map(async (name) => (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname)),
    )
  })
  assert.equal(cachesAfter.length, 1)
  assert(!cachesAfter[0].some((path) => path.startsWith('/v1/')))
  console.log('Offline panel survived HTML and icon failures and switched to the next build on retry.')
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
}
