import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, matchesGlob, relative, sep } from 'node:path'

const masked = '[REDACTED]'

// Filter both JSON fragments and command lines. Prefer dropping the remainder
// of a sensitive line to guessing where a quoted multi-word value ends.
export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, masked)
    .replace(/(?:https?|ssh|ftp|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s"'<>]+/gi, (url) =>
      /@|[?#]|:\/\/[^/:]+:[^0-9]/.test(url) ? masked : url,
    )
    .replace(
      /\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|glpat-|AKIA|ASIA|AIza|npm_|hf_|ya29\.)[\w.+/-]{6,}/gi,
      masked,
    )
    .replace(/\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|\d{6,}:AA[\w-]{25,})/g, masked)
    .replace(/\b(?:bearer|basic)\s+(?!\[REDACTED\])[^\s"',}]+/gi, masked)
    .replace(
      /(?:^|[^\p{L}\p{N}])(?:--?)?(?:[\w-]{0,64}[_-])?(?:authorization|password|passwd|passphrase|пароль|secret|token|access[_-]?key|api[_-]?key|cookie|clientsecret|accesstoken|authtoken|refreshToken|private[_-]?key|секрет|токен)["']?\s*(?::|=|\s)\s*[^\r\n]*/gimu,
      masked,
    )
}

export interface Policy {
  root: string
  project: string
  profile: string
  paused?: boolean
  privateMode?: boolean
  excludedProfiles?: string[]
  excludedProjects?: string[]
  excludedDirectories?: string[]
  excludedConversations?: string[]
}

function contains(root: string, file: string): boolean {
  const part = relative(root, file)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

// Only locally resolvable directories within the explicitly approved project.
// A deny-only subset of .gitignore syntax: no negation or symlink traversal.
export function allowed(policy: Policy, cwd: string, conversation: string, file = false): boolean {
  if (
    policy.paused ||
    policy.privateMode ||
    !isAbsolute(cwd) ||
    !isAbsolute(policy.root) ||
    policy.excludedProfiles?.includes(policy.profile) ||
    policy.excludedProjects?.includes(policy.project) ||
    policy.excludedConversations?.includes(conversation)
  )
    return false
  try {
    const root = realpathSync(policy.root)
    const actual = file ? join(realpathSync(dirname(cwd)), basename(cwd)) : realpathSync(cwd)
    if (
      !contains(root, actual) ||
      policy.excludedDirectories?.some((dir) => contains(realpathSync(dir), actual))
    )
      return false
    for (let dir = file ? dirname(actual) : actual; ; dir = dirname(dir)) {
      const file = join(dir, '.memoryignore')
      const stats = lstatSync(file, { throwIfNoEntry: false })
      if (stats) {
        if (!stats.isFile() || stats.size > 65536) return false
        const local = relative(dir, actual).split(sep).join('/')
        for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
          const rule = line.trim()
          if (!rule || rule.startsWith('#')) continue
          if (rule.startsWith('!') || rule === '/' || rule === '.' || rule === '*') return false
          const pattern = rule.replace(/^\//, '').replace(/\/$/, '')
          const parts = local.split('/')
          for (let i = 0; i < parts.length; i++) {
            if (
              matchesGlob(parts.slice(0, i + 1).join('/'), pattern) ||
              (!rule.includes('/') && matchesGlob(parts[i]!, pattern))
            )
              return false
          }
        }
      }
      if (dir === root) return true
      if (dir === dirname(dir)) return false
    }
  } catch {
    return false
  }
}
