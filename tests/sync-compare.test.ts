import { linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { compareFiles } from '../packages/sync/compare.js'

const cleanup: string[] = []
afterEach(() => {
  for (const root of cleanup.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memrova-reports-'))
  cleanup.push(root)
  const paths = Array.from({ length: 6 }, (_, i) => join(root, 'report-' + i))
  const reports = paths.map((_, i) => ({
    side: i % 3 === 0 ? 'server' : 'device',
    state: {
      format: 'memrova-sync-report-v1',
      sha256: 'f'.repeat(64),
      counts: { revisions: 7, heads: 4, sources: 3, conflicts: 1, deletions: 0 },
      unresolved: 0,
    },
    queue: i % 3 === 0 ? null : { pending: 0, rejected: 0 },
  }))
  const write = () => reports.forEach((value, i) => writeFileSync(paths[i], JSON.stringify(value) + '\n'))
  write()
  return { paths, reports, write, root }
}

it('separates shared revisions, queue state, open conflicts and an unchanged repeat', () => {
  const { reports, paths, write } = fixture()
  expect(compareFiles(paths.slice(0, 3))).toMatchObject({ clean: true, repeat_unchanged: null })
  const result = compareFiles(paths)
  expect(result).toMatchObject({ clean: true, repeat_unchanged: true })
  expect(JSON.stringify(result)).not.toContain('f'.repeat(64))
  reports[2].queue!.pending = 2
  reports[1].queue!.rejected = 1
  write()
  expect(compareFiles(paths)).toMatchObject({
    clean: false,
    repeat_unchanged: false,
    rounds: [{ states_match: true, devices: [{ rejected: 1 }, { pending: 2 }] }, { states_match: true }],
  })
  reports[2].queue!.pending = reports[1].queue!.rejected = 0
  for (const entry of reports) entry.state.unresolved = 1
  write()
  expect(compareFiles(paths)).toMatchObject({
    clean: false,
    repeat_unchanged: true,
    rounds: [{ states_match: true, unresolved: 1 }, { unresolved: 1 }],
  })
})

it('detects equal totals with a different digest or an internally converged but changed second round', () => {
  const { paths, reports, write } = fixture()
  reports[5].state.sha256 = 'b'.repeat(64)
  write()
  expect(compareFiles(paths)).toMatchObject({
    clean: false,
    repeat_unchanged: false,
    rounds: [
      { states_match: true },
      { states_match: false, devices: [{ matches_server: true }, { matches_server: false }] },
    ],
  })
  reports[3].state.sha256 = reports[4].state.sha256 = reports[5].state.sha256
  write()
  expect(compareFiles(paths)).toMatchObject({
    clean: false,
    repeat_unchanged: false,
    rounds: [{ states_match: true }, { states_match: true }],
  })
})

it('rejects malformed, mislabeled, oversized, repeated or non-file input without echoing content', () => {
  const { paths, reports, root, write } = fixture()
  const [server, a, b] = paths
  expect(() => compareFiles([])).toThrow(RangeError)
  expect(() => compareFiles([server, a, b, server, a, b])).toThrow(RangeError)
  expect(() => compareFiles([server, b, b])).toThrow(RangeError)
  expect(() => compareFiles([a, server, b])).toThrow(RangeError)
  expect(() => compareFiles([server, root, b])).toThrow(RangeError)
  const hard = join(root, 'hard')
  linkSync(a, hard)
  expect(() => compareFiles([server, a, hard])).toThrow(RangeError)
  if (process.platform !== 'win32') {
    const link = join(root, 'link')
    symlinkSync(a, link)
    expect(() => compareFiles([server, link, b])).toThrow(RangeError)
  }
  for (const value of [
    'sensitive text',
    ' '.repeat(65536) + JSON.stringify(reports[1]),
    JSON.stringify({ ...reports[1], private: 'sensitive text' }),
  ]) {
    writeFileSync(a, value)
    expect(() => compareFiles([server, a, b])).toThrow(/^Invalid sync report at position 2$/)
  }
  reports[1].state.unresolved = 20
  write()
  expect(() => compareFiles([server, a, b])).toThrow(RangeError)
})
