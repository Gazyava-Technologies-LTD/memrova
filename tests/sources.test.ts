import {
  linkSync,
  chmodSync,
  mkdirSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, it, expect } from 'vitest'
import { readSources, selections } from '../apps/daemon/sources.js'
import { autostart } from '../apps/daemon/autostart.js'
import { tools } from '../packages/mcp/tools.js'

let base: string, path: string, profile: string
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'memrova-sources-')))
  path = join(base, 'sources.json')
  profile = join(base, 'profile')
  mkdirSync(profile)
})
afterEach(() => rmSync(base, { recursive: true, force: true }))
const first = () => ({ source: 'codex', path: profile, profile: 'work', auto_checkpoint: true })
const save = (sources: unknown[]) =>
  writeFileSync(path, JSON.stringify({ version: 1, sources }), { mode: 0o600 })

it('validates every source before activation and keeps global policy separate from the file', () => {
  const next = {
    source: 'opencode',
    profile: 'dev',
    path: join(base, 'opencode.db'),
    harness_version: '2.6.7',
  }
  save([first(), next])
  const plan = readSources(path)
  expect(plan.sources).toHaveLength(2)
  expect(plan.digest).toMatch(/^[a-f0-9]{64}$/)
  expect(selections({ sources: path, private: true, paused: true })).toMatchObject([
    { source: 'codex', profile: 'work', automatic: true },
    { source: 'opencode', profile: 'dev', version: '2.6.7' },
  ])
  expect(tools).not.toHaveProperty('collector_status')
  for (const incompatible of [
    { source: 'codex' },
    { profile: 'x' },
    { path: profile },
    { consent: true },
    { 'auto-checkpoint': true },
    { 'harness-version': '2.6.7' },
  ])
    expect(() => selections({ sources: path, ...incompatible })).toThrow()
  for (const wrong of [
    [],
    [first(), { ...next, profile: 'work' }],
    [first(), { ...first(), profile: 'another' }],
    [{ ...next, harness_version: '3.0' }],
    [{ ...next, auto_checkpoint: true }],
    [{ ...first(), path: 'relative' }],
    [{ ...first(), local: false }],
    [{ ...first(), consent: true }],
    [{ ...first(), source: 'unknown' }],
    [{ ...next, source: 'gemini-cli' }],
    [{ ...first(), profile: 'api_key=synthetic' }],
  ]) {
    save(wrong)
    expect(() => readSources(path)).toThrow()
  }
  writeFileSync(path, '{"version":4,"version":1,"sources":[' + JSON.stringify(first()) + ']}')
  expect(() => readSources(path)).toThrow()
})

it('rejects changed, ambiguous or unsafe manifests and profile links', () => {
  save([first()])
  const digest = readSources(path).digest
  writeFileSync(path, '\n', { flag: 'a' })
  expect(() => selections({ sources: path, 'sources-sha256': digest })).toThrow(/changed/)
  expect(() => selections({ 'sources-sha256': digest })).toThrow()
  if (process.platform === 'win32') linkSync(path, path + '.link')
  else symlinkSync(path, path + '.link')
  expect(() => readSources(path + '.link')).toThrow()
  rmSync(path + '.link')
  if (process.getuid) {
    chmodSync(path, 0o666)
    expect(() => readSources(path)).toThrow()
    chmodSync(path, 0o600)
  }
  symlinkSync(profile, profile + '.link', process.platform === 'win32' ? 'junction' : 'dir')
  save([{ ...first(), path: profile + '.link' }])
  expect(() => readSources(path)).toThrow()
  writeFileSync(path, ' '.repeat(65537))
  expect(() => readSources(path)).toThrow()
})

it.skipIf(process.platform !== 'linux')(
  'pins source selection in the systemd plan and removes the original unit after manifest loss',
  async () => {
    save([first()])
    const options = {
      home: join(base, 'home'),
      project: 'demo',
      root: base,
      unitPath: join(base, 'multi.service'),
      local: true,
      sources: path,
      cli: process.execPath,
    }
    const fingerprint = readSources(path).digest
    const plan = await autostart('plan', options)
    expect(plan.content).toContain('"--sources-sha256" "' + fingerprint + '"')
    expect(plan.content).not.toContain(profile)
    expect((await autostart('apply', options)).changed).toBe(true)
    expect((await autostart('verify', options)).verified).toBe(true)
    save([{ ...first(), profile: 'different' }])
    expect((await autostart('verify', options)).status).toBe('conflict')
    await expect(autostart('apply', options)).rejects.toThrow()
    await expect(
      autostart('plan', { ...options, source: 'codex', profilePath: profile, profile: 'same' }),
    ).rejects.toThrow()
    rmSync(path)
    expect((await autostart('uninstall', { ...options, sourcesDigest: fingerprint })).changed).toBe(true)
  },
)
