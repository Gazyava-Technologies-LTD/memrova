// Check the tracked checkout. Never read a profile directory or print a matched value.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { documentLinks } from './doc-links.mjs'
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
const template = 'examples/systemd/telegram.env.example'
const blocked =
  /(^|\/)(?:node_modules|\.memrova|.*\.env(?:rc)?(?:\..*)?|\.ssh|\.codex|\.claude)(?:\/|$)|\.(?:(?:db|sqlite3?)(?:-wal|-shm|-journal)?|s3\.json|mrv|key|pem|jsonl|zip|log|tgz|dpapi)$/i
const documents = new Map()
const targets = new Map()
let links = 0
let sections = 0
for (const path of paths) {
  if ((path !== template && blocked.test(path)) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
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
  documents.set(path, prose)
  // The docs use ATX headings. Keep Unicode letters and number repeated slugs in document order.
  const ids = new Set()
  for (const [, heading] of prose.matchAll(/^#{1,6}[ \t]+(.+)$/gm)) {
    const slug = heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
      .replaceAll(' ', '-')
    let id = slug
    for (let n = 1; ids.has(id); n++) id = slug + '-' + n
    ids.add(id)
  }
  targets.set(path, ids)
}
for (const [path, prose] of documents) {
  for (const { resolved, fragment } of documentLinks(path, prose)) {
    if (
      !paths.has(resolved) &&
      ![...paths].some((item) => item.startsWith(resolved.replace(/\/$/, '') + '/'))
    )
      problems.push(path + ' points to an untracked or missing path ' + resolved)
    if (fragment && targets.has(resolved)) {
      if (!targets.get(resolved).has(decodeURIComponent(fragment)))
        problems.push(path + ' points to a missing heading in ' + resolved + '#' + fragment)
      sections++
    }
    links++
  }
}
for (const path of ['README.md', 'README.ru.md', template])
  assert(paths.has(path) && lstatSync(path).isFile(), 'Expected a tracked regular file at ' + path)
const example = readFileSync(template, 'utf8')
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
      ' local links including ' +
      sections +
      ' section links, the blank credential template and matching bilingual setup commands.',
  )
