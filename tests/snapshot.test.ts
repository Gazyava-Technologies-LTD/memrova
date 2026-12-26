import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { migrate } from '../packages/database/index.js'
import { createBackup, createDeletionJournal, restoreBackup, verifyBackup } from '../packages/backup/index.js'
import { openSealed, seal } from '../packages/backup/crypto.js'
import { manifestLimit, snapshotLimit } from '../packages/backup/snapshot.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memrova-snapshot-'))
  roots.push(root)
  const home = join(root, 'server')
  const archive = join(root, 'copy')
  const journal = join(root, 'deletions')
  const key = randomBytes(32)
  migrate(home, ['project'])
  const manifest = createBackup(home, archive, key)
  createDeletionJournal(home, journal, key)
  return { root, home, archive, journal, key, manifest }
}

it('reads v1 buffered and streamed snapshots interchangeably and never replaces an existing archive', () => {
  const { root, home, archive, key, manifest } = fixture()
  const original = readFileSync(archive)
  expect(verifyBackup(original, key)).toEqual(manifest)
  const body = openSealed(original, key)
  const copy = join(root, 'from-buffer')
  writeFileSync(copy, seal(body, key))
  expect(verifyBackup(copy, key)).toEqual(manifest)
  const files = readdirSync(root).sort()
  expect(() => createBackup(home, archive, key)).toThrow()
  expect(readFileSync(archive).equals(original)).toBe(true)
  expect(readdirSync(root).sort()).toEqual(files)
})

it('rejects authenticated but malformed manifests, mismatched contents, and incomplete files', () => {
  const { root, archive, key, manifest, journal } = fixture()
  const body = openSealed(archive, key)
  const files = body.subarray(body.indexOf(10) + 1)
  const invalid = join(root, 'bad')
  const destination = join(root, 'target')
  for (const bytes of [
    Buffer.from('short'),
    readFileSync(archive).subarray(0, -1),
    seal(Buffer.alloc(manifestLimit + 1, 0x20), key),
    seal(Buffer.concat([body, Buffer.from('extra')]), key),
    seal(body.subarray(0, -1), key),
    ...[{ bytes: snapshotLimit + 1 }, { sha256: '0'.repeat(64) }, { sequence: 100 }].map((change) => {
      const altered = structuredClone(manifest)
      Object.assign(altered.databases[0], change)
      return seal(Buffer.concat([Buffer.from(JSON.stringify(altered) + '\n'), files]), key)
    }),
  ]) {
    writeFileSync(invalid, bytes)
    expect(() => restoreBackup(invalid, destination, key, journal)).toThrow()
    expect(existsSync(destination)).toBe(false)
  }
})
