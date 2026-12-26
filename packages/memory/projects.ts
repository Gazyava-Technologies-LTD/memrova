import { posix, win32 } from 'node:path'

/** Produce a credential-free key. Unknown for local, unsupported or malformed URLs. */
export function normalizeRemote(raw: string): string | null {
  const value = raw.trim()
  if (/^[A-Za-z]:[\\/]/.test(value) || /[\s\\]/.test(value)) return null
  const scp = !value.includes('://') && value.match(/^(?:[^@/:]+@)?(\[[^\]]+\]|[^@/:]+):(.+)$/)
  try {
    const url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : value)
    if (!['https:', 'http:', 'git:', 'ssh:'].includes(url.protocol)) return null
    if (!url.hostname || /%2f|%5c/i.test(url.pathname)) return null
    let path = decodeURIComponent(url.pathname)
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
    if (!path || /[?#@\\\s\x00-\x1f]/.test(path)) return null
    const host = url.hostname.toLowerCase()
    if (host === 'github.com') path = path.toLowerCase()
    const standard =
      (url.protocol === 'ssh:' && url.port === '22') || (url.protocol === 'git:' && url.port === '9418')
    return host + (url.port && !standard ? ':' + url.port : '') + path
  } catch {
    return null
  }
}

export interface Binding {
  project_id: string
  root?: string
  remote_key?: string
  device: string
  profile: string
  explicit_override?: boolean
}

type Resolution =
  | { state: 'matched'; project_id: string }
  | { state: 'ambiguous'; candidates: string[] }
  | { state: 'new'; remote_key?: string }

function canonical(path: string) {
  if (win32.isAbsolute(path) && !posix.isAbsolute(path)) {
    return win32.normalize(path).replaceAll('\\', '/').replace(/\/$/, '').toLowerCase()
  }
  if (!posix.isAbsolute(path)) throw new Error('An absolute canonical root is required')
  return posix.normalize(path).replace(/\/$/, '')
}

function choose(ids: string[]): Resolution {
  const candidates = [...new Set(ids)].sort()
  return candidates.length === 1
    ? { state: 'matched', project_id: candidates[0] }
    : { state: 'ambiguous', candidates }
}

/** Roots must already be resolved against symlinks by the device. Never combine uncertain matches. */
export function resolveProject(
  local: { root: string; remotes: string[]; device: string; profile: string },
  bindings: Binding[],
): Resolution {
  const root = canonical(local.root)
  const here = bindings
    .filter((b) => b.root && b.device === local.device && b.profile === local.profile)
    .map((b) => ({ ...b, path: canonical(b.root!) }))
  const overrides = here.filter(
    (b) => b.explicit_override && (b.path === root || root.startsWith(b.path + '/')),
  )
  if (overrides.length) {
    const depth = Math.max(...overrides.map((b) => b.path.length))
    return choose(overrides.filter((b) => b.path.length === depth).map((b) => b.project_id))
  }
  const exact = here.filter((b) => b.path === root)
  const keys = new Set(local.remotes.map(normalizeRemote).filter((key): key is string => key !== null))
  const remote = bindings.filter((b) => b.remote_key && keys.has(b.remote_key))
  const known = new Set(remote.map((b) => b.remote_key))
  if (keys.size > 1 && known.size !== keys.size) {
    return { state: 'ambiguous', candidates: [...new Set(remote.map((b) => b.project_id))].sort() }
  }
  if (remote.length) return choose([...remote, ...exact].map((b) => b.project_id))
  if (keys.size) {
    if (exact.length)
      return { state: 'ambiguous', candidates: [...new Set(exact.map((b) => b.project_id))].sort() }
    return { state: 'new', remote_key: [...keys][0] }
  }
  return exact.length ? choose(exact.map((b) => b.project_id)) : { state: 'new' }
}
