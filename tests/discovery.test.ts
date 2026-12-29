import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { discover } from '../packages/adapters/discovery.js'

let temp: string | undefined

afterEach(async () => {
  vi.unstubAllEnvs()
  if (temp) await rm(temp, { recursive: true, force: true })
  temp = undefined
})

it('separates executable candidates from earlier synthetic evidence and never executes them', async () => {
  temp = await mkdtemp(join(tmpdir(), 'memrova-discovery-'))
  const bin = join(temp, 'bin')
  const marker = join(temp, 'ran')
  const extension = process.platform === 'win32' ? '.cmd' : ''
  await mkdir(bin)
  const executable = process.platform === 'win32'
    ? `@echo reached>"${marker}"\r\n`
    : `#!/bin/sh\n: > '${marker.replaceAll("'", "'\\''")}'\n`
  await writeFile(join(bin, 'codex' + extension), executable, { mode: 0o700 })
  await writeFile(join(bin, 'agy' + extension), executable, { mode: 0o700 })
  await mkdir(join(bin, 'cursor' + extension))
  vi.stubEnv('PATH', bin)
  vi.stubEnv('CODEX_HOME', join(temp, 'private-profile'))

  const results = await discover()
  expect(results.map(({ id }) => id)).toEqual([
    'codex', 'claude-code', 'antigravity', 'cursor', 'opencode', 'gemini-cli', 'generic',
  ])
  expect(results[0]).toMatchObject({
    installation: { status: 'candidate_found', command: 'codex', version: null },
    profiles: 'not_checked',
    testedVersion: '0.172.0-alpha.2',
    capabilities: { history: { status: 'verified' }, startupHook: { status: 'verified' }, deliveryAcknowledgment: { status: 'unverified' } },
  })
  expect(results[1]).toMatchObject({
    testedVersion: '2.1.358',
    capabilities: { startupHook: { status: 'verified' }, skills: { status: 'limited' }, deliveryAcknowledgment: { status: 'unverified' } },
  })
  expect(results[2]).toMatchObject({
    installation: { status: 'candidate_found', command: 'agy', version: null },
    testedVersion: '1.6.4',
    capabilities: { mcp: { status: 'limited' }, history: { status: 'unsupported' } },
  })
  expect(results[3].installation.status).toBe('not_detected')
  expect(results[4]).toMatchObject({
    installation: { status: 'not_detected', version: null },
    testedVersion: '2.6.7',
    capabilities: {
      history: { status: 'limited', detail: expect.stringContaining('1.19.6 and 2.6.7') },
      plugins: { status: 'limited', reference: 'docs/opencode-context.md' },
      startupHook: { status: 'unverified' },
      mcp: { status: 'verified', reference: 'docs/registration.md' },
    },
  })
  expect(results[5]).toMatchObject({
    installation: { status: 'not_detected', version: null },
    testedVersion: '0.74.1',
    capabilities: {
      history: { status: 'limited' },
      mcp: { status: 'verified', reference: 'docs/gemini-registration.md' },
      startupHook: { status: 'limited', reference: 'docs/gemini-start-evidence.md' },
    },
  })
  expect(results.at(-1)).toMatchObject({
    installation: { status: 'not_applicable', version: null },
    capabilities: { mcp: { status: 'verified' } },
  })
  expect(JSON.stringify(results)).not.toContain(temp)
  await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('ignores empty and relative PATH entries', async () => {
  // Windows returns an absolute path for relative() across different drives.
  temp = await mkdtemp(join(process.cwd(), 'memrova-discovery-'))
  const extension = process.platform === 'win32' ? '.cmd' : ''
  await writeFile(join(temp, 'claude' + extension), '', { mode: 0o700 })
  vi.stubEnv('PATH', ['', relative(process.cwd(), temp), '.'].join(delimiter))
  const claude = (await discover()).find(({ id }) => id === 'claude-code')
  expect(claude?.installation).toEqual({ status: 'not_detected', version: null })
})
