import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { autostart, type AutostartOptions } from '../apps/daemon/autostart.js'

const race = vi.hoisted(() => ({
  beforeRename: undefined as ((path: string) => Promise<void>) | undefined,
  afterRename: undefined as ((path: string) => Promise<void>) | undefined,
}))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async rename(from: string, to: string) {
      await race.beforeRename?.(from)
      await fs.rename(from, to)
      await race.afterRename?.(from)
    },
  }
})

describe.skipIf(process.platform !== 'linux')('explicit systemd user unit registration', () => {
  let base: string, unitDirectory: string, options: AutostartOptions

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'memrova-systemd-')))
    unitDirectory = join(base, 'units')
    options = {
      unitPath: join(unitDirectory, 'memrova-fixture.service'),
      root: join(base, 'project $TREE %n'),
      home: join(base, 'data'),
      project: 'fixture',
      cli: join(base, 'cli with spaces "and quotes" \\.js'),
      local: true,
      branch: '-main',
    }
    await mkdir(unitDirectory, { mode: 0o700 })
    await mkdir(options.root)
    await mkdir(options.home, { mode: 0o700 })
    await writeFile(options.cli, 'throw new Error("This fixture must not run")\n')
  })

  afterEach(async () => {
    race.beforeRename = undefined
    race.afterRename = undefined
    await rm(base, { recursive: true, force: true })
  })

  it('plans without writes and applies, verifies and uninstalls only its own unit', async () => {
    const neighbor = join(unitDirectory, 'neighbor.service')
    const unrelated = '[Service]\nExecStart=/usr/bin/true\n'
    await writeFile(neighbor, unrelated)
    await writeFile(join(options.home, 'local.db'), 'Synthetic history')

    const plan = await autostart('plan', options)
    expect(plan).toMatchObject({ status: 'add', registered: false, backend: 'systemd-user' })
    expect(plan.content).toContain(`"${options.root.replace('%n', '%%n')}"`)
    expect(plan.content).toContain('\\"and quotes\\" \\\\.js')
    expect(plan.content).toContain('"--branch=-main"')
    expect(plan.content).toContain('"--local"')
    expect(plan.content).toContain('WantedBy=default.target')
    expect(await readdir(unitDirectory)).toEqual(['neighbor.service'])
    expect(await autostart('verify', options)).toMatchObject({ status: 'missing', verified: false })

    expect(await autostart('apply', options)).toMatchObject({ changed: true, registered: true })
    expect(await readFile(options.unitPath, 'utf8')).toBe(plan.content)
    expect((await lstat(options.unitPath)).mode & 0o777).toBe(0o600)
    expect(await autostart('apply', options)).toMatchObject({ changed: false, registered: true })
    expect(await autostart('verify', options)).toMatchObject({ verified: true, registered: true })

    await rm(options.cli)
    expect(await autostart('uninstall', options)).toMatchObject({ changed: true, registered: false })
    expect(await autostart('uninstall', options)).toMatchObject({ changed: false, registered: false })
    expect(await readFile(neighbor, 'utf8')).toBe(unrelated)
    expect(await readFile(join(options.home, 'local.db'), 'utf8')).toBe('Synthetic history')
    expect(await readdir(unitDirectory)).toEqual(['neighbor.service'])
  })

  it('requires a pinned version and a canonical database for the OpenCode user service', async () => {
    const profilePath = join(base, 'OpenCode fixture.db')
    const user = {
      ...options,
      source: 'opencode' as const,
      profile: 'fixture',
      profilePath,
      harnessVersion: '2.6.7',
    }
    await writeFile(profilePath, '')
    await expect(autostart('plan', { ...user, harnessVersion: 'latest' })).rejects.toThrow(/version/)
    await expect(autostart('apply', { ...user, profilePath: options.root })).rejects.toThrow(/database/)
    await expect(autostart('plan', { ...user, autoCheckpoint: true })).rejects.toThrow(/checkpoints/)
    expect((await autostart('plan', user)).content).toContain('"--harness-version" "2.6.7"')
    expect((await autostart('apply', user)).registered).toBe(true)
    expect((await autostart('verify', user)).verified).toBe(true)
    expect((await autostart('uninstall', user)).changed).toBe(true)
    expect(await readFile(profilePath, 'utf8')).toBe('')
  })

  it('validates the Gemini runtime directory and pinned version before installing', async () => {
    const profilePath = join(base, 'Gemini fixture')
    const user = {
      ...options,
      source: 'gemini-cli' as const,
      profile: 'fixture',
      profilePath,
      harnessVersion: '0.74.1',
    }
    await mkdir(profilePath)
    await symlink(profilePath, profilePath + '-link')
    await expect(autostart('plan', { ...user, harnessVersion: 'latest' })).rejects.toThrow(/version/)
    await expect(autostart('apply', { ...user, profilePath: profilePath + '-link' })).rejects.toThrow(
      /canonical/,
    )
    await expect(autostart('plan', { ...user, autoCheckpoint: true })).rejects.toThrow(/checkpoints/)
    expect((await autostart('plan', user)).content).toContain('"--harness-version" "0.74.1"')
    expect((await autostart('apply', user)).registered).toBe(true)
    expect((await autostart('verify', user)).verified).toBe(true)
    expect((await autostart('uninstall', user)).changed).toBe(true)
  })

  it('preserves foreign units, changed options and edits to a Memrova unit', async () => {
    const foreign = '# Another tool owns this\n[Service]\nExecStart=/usr/bin/false\n'
    await writeFile(options.unitPath, foreign, { mode: 0o600 })
    expect(await autostart('plan', options)).toMatchObject({ status: 'conflict' })
    await expect(autostart('apply', options)).rejects.toThrow('unmanaged or has changed')
    await expect(autostart('uninstall', options)).rejects.toThrow('unmanaged or has changed')
    expect(await readFile(options.unitPath, 'utf8')).toBe(foreign)
    await rm(options.unitPath)

    await autostart('apply', options)
    const original = await readFile(options.unitPath, 'utf8')
    await expect(autostart('apply', { ...options, local: false })).rejects.toThrow('unmanaged or has changed')
    expect(await readFile(options.unitPath, 'utf8')).toBe(original)
    const edited = original + '# User preference\n'
    await writeFile(options.unitPath, edited)
    expect(await autostart('verify', options)).toMatchObject({ verified: false, status: 'conflict' })
    await expect(autostart('uninstall', options)).rejects.toThrow('unmanaged or has changed')
    expect(await readFile(options.unitPath, 'utf8')).toBe(edited)
    expect(await readdir(unitDirectory)).toEqual(['memrova-fixture.service'])
  })

  it('refuses symlinks, nonprivate destinations and invalid arguments without writing', async () => {
    const outside = join(base, 'outside.service')
    await writeFile(outside, 'outside')
    await symlink(outside, options.unitPath)
    await expect(autostart('apply', options)).rejects.toThrow('unmanaged or has changed')
    await expect(autostart('uninstall', options)).rejects.toThrow('unmanaged or has changed')
    expect(await readFile(outside, 'utf8')).toBe('outside')
    await rm(options.unitPath)

    const alias = join(base, 'alias')
    await symlink(unitDirectory, alias)
    await expect(
      autostart('apply', { ...options, unitPath: join(alias, 'redirect.service') }),
    ).rejects.toThrow('user-owned')
    await chmod(unitDirectory, 0o777)
    await expect(autostart('apply', options)).rejects.toThrow('user-owned')
    await chmod(unitDirectory, 0o700)
    for (const invalid of [
      { unitPath: './memrova-fixture.service' },
      { unitPath: join(unitDirectory, 'memrova-fixture.timer') },
      { project: '../different' },
      { branch: 'name\n[Service]' },
      { home: join(base, 'invalid\npath') },
      { node: join(base, 'a quote ".bin') },
      { source: 'codex' as const },
      { autoCheckpoint: true },
    ])
      await expect(autostart('apply', { ...options, ...invalid })).rejects.toThrow()
    expect(await readdir(unitDirectory)).toEqual([])
  })

  it('allows concurrent repeats and never overwrites an existing unit', async () => {
    const writes = await Promise.all([autostart('apply', options), autostart('apply', options)])
    expect(writes.map(({ changed }) => changed).sort()).toEqual([false, true])
    const removals = await Promise.all([autostart('uninstall', options), autostart('uninstall', options)])
    expect(removals.map(({ changed }) => changed).sort()).toEqual([false, true])
    expect(await readdir(unitDirectory)).toEqual([])
  })

  it('restores a manual edit that arrives after removal checks the existing unit', async () => {
    await autostart('apply', options)
    const edited = (await readFile(options.unitPath, 'utf8')) + '# Concurrent manual change\n'
    race.beforeRename = (path) => writeFile(path, edited)
    await expect(autostart('uninstall', options)).rejects.toThrow('unmanaged or has changed')
    expect(await readFile(options.unitPath, 'utf8')).toBe(edited)
    expect(await readdir(unitDirectory)).toEqual(['memrova-fixture.service'])
  })

  it('keeps both files if a concurrent edit and replacement prevent restoring the old path', async () => {
    await autostart('apply', options)
    const edited = (await readFile(options.unitPath, 'utf8')) + '# Concurrent manual change\n'
    race.beforeRename = (path) => writeFile(path, edited)
    race.afterRename = (path) => writeFile(path, '# New unit\n', { flag: 'wx' })
    await expect(autostart('uninstall', options)).rejects.toThrow('moved file was kept')
    expect(await readFile(options.unitPath, 'utf8')).toBe('# New unit\n')
    const staging = (await readdir(unitDirectory)).find((name) => name.startsWith('.memrova-autostart-'))
    expect(staging).toBeDefined()
    expect(await readFile(join(unitDirectory, staging!, 'memrova-fixture.service'), 'utf8')).toBe(edited)
  })

  it.skipIf(process.env.MEMROVA_SYSTEMD_ANALYZE !== '1')(
    'passes native systemd user-unit verification in isolation',
    async () => {
      const node = join(base, 'node %n $TREE with spaces')
      const profilePath = join(base, 'synthetic profile')
      const isolatedHome = join(base, 'isolated-home')
      const runtime = join(base, 'runtime')
      await writeFile(node, '#!/usr/bin/sh\nexit 97\n', { mode: 0o700 })
      await Promise.all([mkdir(profilePath), mkdir(isolatedHome), mkdir(runtime, { mode: 0o700 })])
      const fixture = {
        ...options,
        node,
        source: 'claude-code' as const,
        profilePath,
        profile: '-fixture',
        autoCheckpoint: true,
        private: true,
        paused: true,
      }
      expect(await autostart('apply', fixture)).toMatchObject({ registered: true })
      const content = await readFile(options.unitPath, 'utf8')
      for (const flag of [
        '--source',
        '--profile=-fixture',
        '--path',
        '--auto-checkpoint',
        '--paused',
        '--private',
      ]) {
        expect(content).toContain(`"${flag}"`)
      }
      const verify = () =>
        spawnSync(
          'bwrap',
          [
            '--die-with-parent',
            '--unshare-all',
            '--clearenv',
            '--ro-bind',
            '/usr',
            '/usr',
            '--symlink',
            'usr/lib',
            '/lib',
            '--symlink',
            'usr/lib64',
            '/lib64',
            '--dev',
            '/dev',
            '--proc',
            '/proc',
            '--tmpfs',
            '/tmp',
            '--ro-bind',
            base,
            base,
            '--bind',
            runtime,
            runtime,
            '--setenv',
            'HOME',
            isolatedHome,
            '--setenv',
            'XDG_RUNTIME_DIR',
            runtime,
            '--setenv',
            'XDG_CONFIG_HOME',
            isolatedHome,
            '--setenv',
            'XDG_DATA_HOME',
            isolatedHome,
            '--setenv',
            'SYSTEMD_UNIT_PATH',
            `${unitDirectory}:/usr/lib/systemd/user`,
            '--setenv',
            'PATH',
            '/usr/bin',
            '/usr/bin/systemd-analyze',
            '--user',
            '--generators=no',
            '--recursive-errors=yes',
            'verify',
            options.unitPath,
          ],
          { encoding: 'utf8', timeout: 15_000 },
        )
      const result = verify()
      expect(result.error).toBeUndefined()
      expect(result.status, result.stderr).toBe(0)
      // systemd 255 checks for the system bus even though this namespace has no /run.
      expect(result.stderr).toMatch(/^(?:Failed to connect to system bus: No such file or directory\n)?$/)
      await writeFile(options.unitPath, content + '\n[Service]\nInvalidMemrovaFixture=yes\n')
      const invalid = verify()
      expect(invalid.error).toBeUndefined()
      expect(invalid.status).toBe(1)
      expect(invalid.stderr).toContain('InvalidMemrovaFixture')
      expect(existsSync(join(unitDirectory, 'default.target.wants'))).toBe(false)
    },
  )
})
