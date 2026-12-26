import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

export async function checkCodexDiscovery(root, env) {
  const child = spawn('codex', ['app-server', '--stdio'], {
    env,
    cwd: root,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout })
  const replies = new Map()
  lines.on('line', (line) => {
    const message = JSON.parse(line)
    replies.get(message.id)?.(message)
  })
  let id = 0
  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const key = ++id
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 4000)
      replies.set(key, (reply) => {
        clearTimeout(timer)
        replies.delete(key)
        if (reply.error) reject(new Error(`${method}: ${reply.error.message}`))
        else resolve(reply.result)
      })
      send({ id: key, method, params })
    })
  try {
    await request('initialize', {
      clientInfo: { name: 'memrova-test', version: '1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    })
    send({ method: 'initialized' })
    const [hooks, skills] = await Promise.all([
      request('hooks/list', { cwds: [root] }),
      request('skills/list', { cwds: [root], forceReload: true }),
    ])
    const hook = hooks.data[0].hooks.find((item) => item.sourcePath === join(env.CODEX_HOME, 'hooks.json'))
    assert.equal(hook?.eventName, 'sessionStart')
    assert.equal(hook.matcher, 'startup|resume')
    assert(skills.data[0].skills.some((item) => item.name === 'memrova'))
    return hook
  } finally {
    child.stdin.end()
    child.kill()
    lines.close()
  }
}
