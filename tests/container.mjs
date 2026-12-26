import { randomUUID } from 'node:crypto'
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
const { app, url } = await start({ home, web: true }, '127.0.0.1', 0)
try {
  const owner = await new Client(url).login(password)
  assert.deepEqual(await owner.request('/v1/projects'), ['a', 'b'])
  assert.match(await (await fetch(url)).text(), /Memrova/)
  console.log('Offline container started with FTS5, sqlite-vec, owner and panel.')
} finally {
  await app.close()
}
