const shell = 'memrova-shell-__MEMROVA_SHELL_REVISION__'
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const response = await fetch('/', { cache: 'reload', credentials: 'omit' })
    if (!response.ok) throw new Error('Panel shell unavailable')
    const html = await response.clone().text()
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[\w./-]+)"/g)].map(match => match[1])
    const cache = await caches.open(shell)
    try {
      await cache.addAll(['/memrova.svg', '/memrova.webmanifest', ...assets])
      await cache.put('/', response)
    } catch (error) {
      await caches.delete(shell)
      throw error
    }
    await self.skipWaiting()
  })())
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('memrova-shell-') && key !== shell) await caches.delete(key)
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(request).catch(async () => await (await caches.open(shell)).match('/') || Response.error()))
  } else if (url.pathname.startsWith('/assets/') || ['/memrova.svg', '/memrova.webmanifest'].includes(url.pathname)) {
    event.respondWith((async () => await (await caches.open(shell)).match(url.pathname) || await fetch(request))())
  }
})
