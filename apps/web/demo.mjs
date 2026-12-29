import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'

// Use a separate bundle and origin so the demo never loads a real panel or proxies its API.
export async function previewDemo(port = 4173) {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'memrova-demo-'))
  const config = {
    root: fileURLToPath(new URL('.', import.meta.url)),
    mode: 'demo',
    appType: 'mpa',
    logLevel: 'error',
    build: { outDir: temp.path, emptyOutDir: false },
  }
  let server
  try {
    await build(config)
    server = await preview({
      ...config,
      preview: { host: '127.0.0.1', port, proxy: {}, open: false },
    })
    const address = server.httpServer.address()
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1')
      throw Error('A loopback address is required for the demo')
    return {
      url: 'http://127.0.0.1:' + address.port + '/',
      async close() {
        try {
          await server.close()
        } finally {
          temp.remove()
        }
      },
    }
  } catch (error) {
    await server?.close()
    temp.remove()
    throw error
  }
}

if (import.meta.main) {
  const demo = await previewDemo()
  console.log('Memrova demo  ' + demo.url + '\nSynthetic data only. Press Ctrl+C to stop.')
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void demo.close())
}
