import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'
import { importExport } from '../dist/packages/adapters/exports.js'
import { watchGeminiProfile } from '../dist/packages/adapters/gemini-live.js'
import { searchMessages } from '../dist/packages/database/messages.js'
import { enqueueMessage, initializeCache } from '../dist/packages/sync/index.js'

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
const root = '/fixture/project'
const foreign = '/fixture/foreign'
const profile = join(process.env.HOME, '.gemini')
const cli = '/fixture/package/bundle/gemini.js'
const cache = '/fixture/cache.db'
const stream = 'project:demo'
const options = { path: profile, root, profile: 'fixture', project: 'demo' }
const execute = promisify(execFile)
const prompts = new Set([
  'baselinecanary',
  'watchedprompt',
  'foreignprojectcanary',
  'foreignworkspacecanary',
  'privatecanary',
  'resumedprompt',
])
const requests = []
const server = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    const user = body.contents?.findLast((turn) => turn.role === 'user')
    const prompt = [...prompts].find((candidate) =>
      user?.parts?.some((part) => typeof part.text === 'string' && part.text.includes(candidate)),
    )
    if (!prompts.has(prompt) || req.method !== 'POST' || !req.url?.includes(':streamGenerateContent')) {
      res.writeHead(400).end()
      return
    }
    requests.push(prompt)
    const response = {
      candidates: [
        { content: { role: 'model', parts: [{ text: prompt + 'answer' }] }, finishReason: 'STOP' },
      ],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify(response) + '\n\n')
  } catch {
    res.writeHead(400).end()
  }
})

mkdirSync(root)
mkdirSync(foreign)
mkdirSync(profile, { recursive: true })
writeFileSync(
  join(profile, 'settings.json'),
  JSON.stringify({
    security: { auth: { selectedType: 'gemini-api-key' } },
    privacy: { usageStatisticsEnabled: false },
  }),
)
writeFileSync(
  join(profile, 'trustedFolders.json'),
  JSON.stringify({
    [root]: 'TRUST_FOLDER',
    [foreign]: 'TRUST_FOLDER',
  }),
)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const env = {
  ...process.env,
  GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:' + server.address().port,
  GEMINI_API_KEY: 'synthetic-fixture-key',
  NO_COLOR: '1',
}
const run = async (prompt, cwd = root, args = []) => {
  const { stdout } = await execute(
    process.execPath,
    [cli, '-m', 'gemini-2.5-flash', '-p', prompt, '--output-format', 'json', ...args],
    { cwd, env, timeout: 8000 },
  )
  const result = JSON.parse(stdout)
  assert.equal(result.response, prompt + 'answer')
  return result.session_id
}

let db = new DatabaseSync(cache)
let stop = () => {}
const accept = (row) => enqueueMessage(db, stream, row)
const outbox = () => db.prepare('SELECT operation FROM outbox').all()
const search = (value) => searchMessages(db, value, 20, stream)
const watch = (policy = {}) => watchGeminiProfile(db, { ...options, ...policy }, accept, () => {}, 100)
const waitFor = async (value) => {
  for (let attempts = 0; attempts < 25; attempts++) {
    if (search(value).length === 1) return
    await setTimeout(100)
  }
  assert.fail('Timed out waiting for the collected Gemini message')
}

try {
  initializeCache(db)
  assert.equal(
    (await execute(process.execPath, [cli, '--version'], { cwd: root, env })).stdout.trim(),
    '0.74.1',
  )
  await run('baselinecanary')
  stop = watch()
  const watchedId = await run('watchedprompt')
  await waitFor('watchedpromptanswer')
  assert.equal(outbox().length, 2)

  await run('foreignprojectcanary', foreign)
  const foreignWorkspaceId = await run('foreignworkspacecanary', root, ['--include-directories', foreign])
  await setTimeout(250)
  assert.equal(outbox().length, 2)
  stop()
  stop = watch({ privateMode: true })
  const privateId = await run('privatecanary')
  stop()
  db.close()
  db = new DatabaseSync(cache)
  stop = watch()
  await run('resumedprompt')
  await waitFor('resumedpromptanswer')

  const { projects } = JSON.parse(readFileSync(join(profile, 'projects.json'), 'utf8'))
  const chats = join(profile, 'tmp', projects[root], 'chats')
  const sessions = new Map(
    readdirSync(chats)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => {
        const path = join(chats, name)
        const header = JSON.parse(readFileSync(path, 'utf8').split('\n', 1)[0])
        return [header.sessionId, path]
      }),
  )
  const exported = (id) =>
    importExport(
      db,
      {
        ...options,
        path: sessions.get(id),
        source: 'gemini-cli',
        importExisting: true,
      },
      accept,
    )
  assert.equal(exported(watchedId).known, 2)
  assert.equal(exported(privateId).added, 0)
  assert.equal(exported(foreignWorkspaceId).outsideProject, 3)
  assert.equal(outbox().length, 4)
  for (const canary of [
    'baselinecanary',
    'foreignprojectcanary',
    'foreignworkspacecanary',
    'privatecanary',
  ]) {
    assert.equal(search(canary).length, 0)
    assert.equal(search(canary + 'answer').length, 0)
    assert.equal(JSON.stringify(outbox()).includes(canary), false)
  }
  assert.deepEqual(new Set(requests), prompts)
  console.log('Gemini CLI 0.74.1: four public messages after restart, zero private or foreign messages.')
} finally {
  stop()
  db.close()
  server.close()
}
