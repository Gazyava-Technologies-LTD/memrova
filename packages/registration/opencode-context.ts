import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { readdir } from 'node:fs/promises'
import { hookArgs, type Entry, type State } from './config.js'
import { read, subdirectories, missing } from './files.js'

const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex')

export function validContextModel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}\/[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,191}$/.test(value)
  )
}

// Only JSON string literals enter this executable file. OpenCode loads it
// directly from the selected profile, outside the Memrova installation.
function plugin(state: State, contextModel: string) {
  const grant = { root: state.root, model: contextModel, node: state.node, args: hookArgs(state) }
  const header = `// Managed by Memrova for OpenCode ${state.harnessVersion}.
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'

const grant = ${JSON.stringify(grant, null, 2)}

function packet() {
  return new Promise((resolve) => {
    const child = execFile(grant.node, grant.args, {
      cwd: grant.root, timeout: 5000, maxBuffer: 256 * 1024, shell: false
    }, (error, stdout) => {
      if (error) return resolve()
      try {
        const { hookSpecificOutput } = JSON.parse(stdout)
        resolve(hookSpecificOutput?.additionalContext)
      } catch {
        resolve()
      }
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify({ hook_event_name: 'OpenCodeRequest', cwd: grant.root }))
  })
}

`
  if (state.harnessVersion === '2.6.7')
    return (
      header +
      `export default {
  id: 'memrova',
  async setup(ctx) {
    await ctx.session.hook('context', async (event) => {
      try {
        const { sessionID, model, system } = event
        const { project, directory, workspaceID } = ctx.location
        if (!sessionID || !project.id || !Array.isArray(system) || workspaceID !== undefined ||
            !model.providerID || !model.id || model.providerID + '/' + model.id !== grant.model ||
            realpathSync(directory) !== grant.root || realpathSync(project.directory) !== grant.root) return
        const session = await ctx.session.get({ sessionID })
        if (session.id !== sessionID || session.projectID !== project.id ||
            session.parentID || session.fork || session.revert ||
            realpathSync(session.location.directory) !== grant.root) return
        const text = await packet()
        if (typeof text === 'string' && text.includes('<memrova-context id="')) system.push({ type: 'text', text })
      } catch {
        // Keep the original request intact if the local service is unavailable.
      }
    })
  }
}
`
    )
  return (
    header +
    `export async function Memrova({ client, project, directory, worktree }) {
  return {
    'experimental.chat.system.transform': async ({ sessionID, model }, output) => {
      try {
        if (!sessionID || !project.id || !Array.isArray(output.system) ||
            !model.providerID || !model.id || model.providerID + '/' + model.id !== grant.model ||
            realpathSync(directory) !== grant.root || realpathSync(worktree) !== grant.root) return
        const { data: session } = await client.session.get({ path: { id: sessionID }, throwOnError: true })
        if (session.id !== sessionID || session.version !== '1.19.6' ||
            session.projectID !== project.id || session.parentID || session.workspaceID ||
            session.revert || realpathSync(session.directory) !== grant.root) return
        const context = await packet()
        if (typeof context === 'string' && context.includes('<memrova-context id="')) output.system.push(context)
      } catch {
        // Keep the original request intact if the local service is unavailable.
      }
    },
  }
}
`
  )
}

export async function openCodeContext(
  profile: string,
  state: State,
  model: string | undefined,
  removing: boolean,
): Promise<Entry> {
  const modern = state.harnessVersion === '2.6.7'
  const path = modern
    ? join(profile, 'plugins', 'memrova', 'index.js')
    : join(profile, 'plugins', 'memrova.js')
  const owned = state.created.hook
  const entry = {
    feature: 'hook',
    path,
    target: modern ? 'session.hook.context' : 'experimental.chat.system.transform',
  } as const
  if (!owned && (!model || removing)) return { ...entry, status: 'unsupported' }
  if (!removing && process.platform !== 'linux')
    throw new RangeError('The OpenCode context plugin requires Linux')
  await subdirectories(profile, path)
  if (modern && !removing) {
    const files = await readdir(dirname(path)).catch((error: unknown) => {
      if (!missing(error)) throw error
      return []
    })
    if (files.some((name) => name !== 'index.js'))
      return { ...entry, status: 'conflict', detail: 'The OpenCode plugin folder has unmanaged files' }
  }
  const before = await read(path)
  if (owned) {
    if (
      owned.length !== 2 ||
      !validContextModel(owned[0]) ||
      before === undefined ||
      fingerprint(before) !== owned[1]
    )
      return { ...entry, status: 'conflict', detail: 'Owned OpenCode plugin was edited or removed' }
    if (model && model !== owned[0])
      throw new RangeError('Uninstall before changing the approved context model')
    return removing
      ? { ...entry, status: 'remove', change: { path, before } }
      : { ...entry, status: 'present', detail: owned[0] }
  }
  if (before !== undefined)
    return { ...entry, status: 'conflict', detail: 'An unmanaged OpenCode plugin occupies the target' }
  if (!validContextModel(model)) throw new RangeError('Select a context model')
  const after = plugin(state, model)
  return {
    ...entry,
    status: 'add',
    detail: model,
    created: [model, fingerprint(after)],
    change: { path, after },
  }
}
