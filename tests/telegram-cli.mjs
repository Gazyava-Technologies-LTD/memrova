import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'memrova-tg-cli-'))
const path = join(home, 'telegram.env')
const token = '123:' + randomUUID()
const run = (args, expected) => {
  const result = spawnSync(process.execPath, [resolve('dist/apps/cli/index.js'), ...args], {
    env: { ...process.env, MEMROVA_HOME: home, MEMROVA_TELEGRAM_BRIDGE: home },
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal((result.stdout + result.stderr).includes(token), false)
  assert.equal(result.status, expected)
  return result.stdout
}

try {
  const check = ['telegram', 'check', '--telegram-file', path]
  const valid = 'MEMROVA_TELEGRAM_BOT_TOKEN=' + token + '\nMEMROVA_TELEGRAM_OWNER_ID=321\n'
  writeFileSync(path, valid, { mode: 0o600 })
  run(['telegram', 'run', '--telegram-file', path, '--telegram-bridge', home, '--local'], 2)
  run(['server', 'start', '--local'], 2)
  run(['server', 'start', '--telegram-file', path], 2)
  if (process.getuid) {
    assert.deepEqual(JSON.parse(run(check, 0)), { configured: true, notifications: false })
    writeFileSync(path, valid + 'MEMROVA_TELEGRAM_OWNER_ID=123\n')
    run(check, 2)
  } else {
    run(check, 2)
  }
  console.log(
    'Telegram CLI enforced local-only boundaries and private configuration without printing credentials.',
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
