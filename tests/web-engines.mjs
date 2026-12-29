import { execFileSync } from 'node:child_process'

// These tests use real HTTP on loopback. Windows WebKit does not send Secure cookies there.
// The session test verifies that case without weakening the panel's cookie policy.
for (const engine of ['firefox', 'webkit']) {
  const suites = ['demo', 'session']
  if (engine === 'firefox') suites.push('device-sync', 'storage', 'appearance')
  for (const suite of suites)
    execFileSync(process.execPath, ['tests/web-' + suite + '.mjs'], {
      stdio: 'inherit',
      env: { ...process.env, MEMROVA_TEST_BROWSER: engine },
    })
}
