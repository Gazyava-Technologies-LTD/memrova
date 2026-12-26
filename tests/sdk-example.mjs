import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { Client } from 'memrova/sdk'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { exampleTranscript, importTranscript } from '../examples/third-party-adapter.ts'

const run = promisify(execFile)
const home = mkdtempSync(join(tmpdir(), 'memrova-sdk-example-'))
const password = randomUUID()
let server
try {
  await setup(home, password)
  server = await start({ home }, '127.0.0.1', 0)
  const anon = new Client(server.url)
  const owner = await anon.login(password)
  const pair = async (name) => anon.claim(name, (await owner.issuePairing()).code)
  const project = 'example-adapter'
  await owner.createProject(project)
  const writer = await pair('Example writer')
  const reader = new Client(server.url, (await pair('Example reader')).token)
  const stream = 'project:' + project
  const args = ['examples/third-party-adapter.ts']
  const options = {
    timeout: 10000,
    env: {
      ...process.env,
      MEMROVA_URL: server.url,
      MEMROVA_DEVICE_TOKEN: writer.token,
      MEMROVA_STREAM: stream,
    },
  }
  const first = JSON.parse((await run(process.execPath, args, options)).stdout)
  assert.deepEqual(first.outcomes, ['applied', 'applied'])
  const repeated = JSON.parse((await run(process.execPath, args, options)).stdout)
  assert.deepEqual(repeated, first)
  assert.equal((await reader.pull({ stream })).events.length, 2)
  const messages = await Array.fromAsync(reader.messages(stream, first.conversation, 1))
  assert.deepEqual(
    messages.map(({ redacted_text }) => redacted_text),
    exampleTranscript.messages.map(({ redactedText }) => redactedText),
  )
  const changed = structuredClone(exampleTranscript)
  changed.messages[0].redactedText = 'Change the format in the fixture.'
  const writerClient = new Client(server.url, writer.token)
  assert.deepEqual((await importTranscript(writerClient, stream, changed)).receipts[0], {
    op_id: (await importTranscript(writerClient, stream, exampleTranscript)).receipts[0].op_id,
    outcome: 'rejected',
    code: 'op_id_reused',
  })
  await owner.revokeDevice(writer.id)
  await assert.rejects(importTranscript(writerClient, stream, exampleTranscript), {
    statusCode: 401,
    code: 'unauthorized',
  })
  console.log('Third-party adapter exported SDK round trip passed')
} finally {
  await server?.app.close()
  rmSync(home, { recursive: true, force: true })
}
