import { createRequire } from 'node:module'

const { chromium, firefox, webkit } = createRequire(new URL('../apps/web/package.json', import.meta.url))(
  'playwright',
)
export const engine = process.env.MEMROVA_TEST_BROWSER ?? 'chromium'

export async function launchBrowser() {
  const engines = { chromium, firefox, webkit }
  if (!Object.hasOwn(engines, engine)) throw Error('Expected chromium, firefox or webkit')
  const browser = await engines[engine].launch(
    engine === 'chromium' ? { executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium' } : {},
  )
  console.log(engine, browser.version())
  return browser
}
