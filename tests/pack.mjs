import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { documentLinks } from './doc-links.mjs'
import { checkCompiledFiles } from './compiled-files.mjs'
const index = process.argv.indexOf('--schema4')
if (index !== -1) {
  assert(
    process.argv.includes('--install') && process.argv[index + 1]?.endsWith('.tgz'),
    'Expected --install --schema4 PREVIOUS.tgz',
  )
}
const previous = index < 0 ? undefined : resolve(process.argv[index + 1])
const destination = mkdtempSync(join(realpathSync.native(tmpdir()), 'memrova-pack-'))
try {
  const [archive] = JSON.parse(
    execFileSync(
      process.execPath,
      [process.env.npm_execpath, 'pack', '--json', '--pack-destination', destination],
      { encoding: 'utf8' },
    ),
  )
  const files = archive.files.map((file) => file.path)
  checkCompiledFiles(files)
  assert.equal(
    files.filter((path) => /^dist\/apps\/web\/dist\/assets\/index-.*\.js$/.test(path)).length,
    1,
    'Stale web assets',
  )
  const resources = [
    ...['tokens', 'time', 'search', 'checkout'].flatMap((metric) =>
      ['en', 'ru'].flatMap((lang) =>
        ['', '.mobile'].map((size) => `docs/images/resume-${metric}.${lang}${size}.svg`),
      ),
    ),
    'site/memrova.svg',
    'CONTRIBUTING.md',
    'ARCHITECTURE.md',
    'examples/third-party-adapter.ts',
    'examples/systemd/telegram.env.example',
    'examples/systemd/telegram-bridge.conf',
    'examples/systemd/memrova-telegram.service',
  ]
  for (const path of files) {
    if (resources.includes(path)) continue
    assert.match(
      path,
      /^(?:package\.json|LICENSE|(?:SECURITY|CHANGELOG|ROADMAP)\.md|docs\/(?:[\w-]+\.md|images\/overview\.png)|README(?:\.ru)?\.md|skills\/memrova\/SKILL\.md|dist\/(?:apps|packages)\/[\w./-]+\.(?:js|ts|svg|html|css|webmanifest))$/,
    )
  }
  for (const required of [
    ...resources,
    'LICENSE',
    'skills/memrova/SKILL.md',
    'dist/apps/cli/index.js',
    'dist/packages/sdk/index.d.ts',
    'dist/apps/web/dist/index.html',
  ])
    assert(files.includes(required), required)
  let localLinks = 0
  const missing = new Set()
  for (const path of files.filter((file) => file.endsWith('.md'))) {
    const prose = readFileSync(path, 'utf8').replace(/```[^]*?```/g, '')
    for (const { resolved } of documentLinks(path, prose, true)) {
      if (!files.includes(resolved)) missing.add(path + ' -> ' + resolved)
      localLinks++
    }
  }
  assert.deepEqual([...missing], [], 'Missing local links in the npm archive')
  const path = join(destination, archive.filename)
  const bytes = readFileSync(path)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  console.log(
    JSON.stringify({
      name: archive.filename,
      files: files.length,
      localLinks,
      size: bytes.length,
      sha256,
    }),
  )
  if (process.argv.includes('--install')) {
    const { verifyInstall } = await import('./installed-package.mjs')
    verifyInstall(destination, path, createHash('sha512').update(bytes).digest('base64'), previous)
    if (process.argv.includes('--report-digest')) {
      assert(process.env.GITHUB_OUTPUT, 'Expected a GitHub Actions step output file')
      appendFileSync(process.env.GITHUB_OUTPUT, `${process.platform}_${process.arch}=${sha256}\n`)
    }
  }
} finally {
  rmSync(destination, { recursive: true, force: true, maxRetries: 3 })
}
