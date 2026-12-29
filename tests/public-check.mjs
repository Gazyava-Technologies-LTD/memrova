// Check the tracked checkout. Never read a profile directory or print a matched value.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { strict as assert } from 'node:assert'

const paths = new Set(
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean),
)
assert(paths.has('README.md') && paths.has('README.ru.md'), 'Run from a Git checkout at the repository root')
const problems = []
const secrets = [
  /-----BEGIN (?:OPENSSH |RSA |EC |ENCRYPTED )?PRIVATE KEY-----\s+[a-zA-Z0-9+/\s]{200,}/,
  /\b\d{6,16}:[\w-]{30,}\b/,
  /\b(?:ghp_|github_pat_|sk-proj-)[\w-]{24,}/,
  /(?:^|\n)[ \t]*(?:export[ \t]+)?(?:\w+_)?(?:BOT_TOKEN|API_KEY|ACCESS_TOKEN|PRIVATE_KEY|SECRET_ACCESS_KEY)[ \t]*=[ \t]*['"]?[a-zA-Z0-9._:+/-]{16,}/,
]
const blocked =
  /(^|\/)(?:node_modules|\.memrova|\.env(?:\..*)?|telegram\.env|\.ssh|\.codex|\.claude)(?:\/|$)|\.(?:db(?:-wal|-shm)?|mrv|key|pem|sqlite3?|jsonl|zip|log|tgz|dpapi)$/i
let links = 0
for (const path of paths) {
  if (blocked.test(path) || !lstatSync(path).isFile()) {
    problems.push(path + ' is a private, generated or unsupported file type')
    continue
  }
  if (/\.(?:png|ico|woff2?)$/.test(path)) continue
  const body = readFileSync(path, 'utf8')
  if ((path.endsWith('.sh') || path.startsWith('examples/systemd/')) && body.includes('\r'))
    problems.push(path + ' requires LF line endings for Linux and WSL')
  if (secrets.some((pattern) => pattern.test(body))) problems.push(path + ' contains credential-like text')
  if (!path.endsWith('.md')) continue
  const prose = body.replace(/```[^]*?```/g, '')
  for (const match of prose.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g)) {
    const target = (match[1] ?? match[2]).split(/[#?]/)[0]
    if (!target || /^(?:https?:|mailto:)/.test(target)) continue
    const resolved = posix.normalize(posix.join(posix.dirname(path), decodeURIComponent(target)))
    if (
      !paths.has(resolved) &&
      ![...paths].some((item) => item.startsWith(resolved.replace(/\/$/, '') + '/'))
    )
      problems.push(path + ' points to an untracked or missing path ' + resolved)
    links++
  }
}
for (const path of ['README.md', 'README.ru.md', 'examples/systemd/telegram.env.example'])
  assert(paths.has(path) && lstatSync(path).isFile(), 'Expected a tracked regular file at ' + path)
const example = readFileSync('examples/systemd/telegram.env.example', 'utf8')
assert(
  example
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith('#'))
    .join('\n') ===
    'MEMROVA_TELEGRAM_BOT_TOKEN=\nMEMROVA_TELEGRAM_OWNER_ID=\nMEMROVA_TELEGRAM_NOTIFICATIONS=false',
  'Keep the Telegram example empty and notifications off',
)
const commands = (file) =>
  [
    ...readFileSync(file, 'utf8')
      .replaceAll('\r\n', '\n')
      .matchAll(/```sh\n([^]*?)```/g),
  ].map((m) => m[1])
const english = commands('README.md')
assert(english.length >= 3 && english[0].includes('pnpm demo'), 'Keep the runnable first steps in the README')
assert(
  JSON.stringify(english) === JSON.stringify(commands('README.ru.md')),
  'Keep English and Russian setup commands in sync',
)
if (problems.length) {
  console.error(problems.join('\n'))
  process.exitCode = 1
} else
  console.log(
    'Checked ' +
      paths.size +
      ' tracked files, ' +
      links +
      ' local links, the blank credential template and matching bilingual setup commands.',
  )
