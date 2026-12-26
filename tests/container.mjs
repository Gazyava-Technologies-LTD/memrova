import { randomUUID, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import { setup } from '/app/dist/apps/server/auth.js'
import { start } from '/app/dist/apps/server/index.js'
import { Client } from '/app/dist/packages/sdk/index.js'
import { migrate, status } from '/app/dist/packages/database/index.js'
const home = '/data'
const password = randomUUID()
migrate(home, ['a', 'b'])
assert.equal(status(home).vectorVersion, 'v0.1.9')
assert.equal(status(home).databases.length, 3)
await setup(home, password)
const backupDirectory = '/tmp/snapshots'
mkdirSync(backupDirectory, { mode: 0o700 })
const journal = { path: '/tmp/latest.mrv', key: randomBytes(32) }
const { app, url } = await start({ home, web: true, backupDirectory, journal }, '127.0.0.1', 0)
try {
  const owner = await new Client(url).login(password)
  assert.deepEqual(await owner.request('/v1/projects'), ['a', 'b'])
  assert.match(await (await fetch(url)).text(), /Memrova/)
  const deadline = Date.now() + 15000
  let status = await owner.getBackupStatus()
  while (status.state === 'running' && Date.now() < deadline) {
    await sleep(50)
    status = await owner.getBackupStatus()
  }
  assert.equal(status.state, 'verified')
  assert.equal(status.latest.databases, 3)
  console.log('Offline container started with FTS5, sqlite-vec, owner, panel and a verified online backup.')
} finally {
  await app.close()
}
