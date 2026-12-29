import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import workflow from './workflow.json' with { type: 'json' }

export const { search, checkout } = workflow
const { groups } = search
const sum = (values) => values.reduce((total, x) => total + x, 0)
function combine(...rows) {
  return {
    count: sum(rows.map((r) => r.count)),
    hits: [0, 1].map((i) => sum(rows.map((r) => r.hits[i]))),
  }
}
export const crossLanguage = combine(groups['ru-en'], groups['en-ru'])
export const scopeAndVersion = combine(groups['similar-scope'], groups.superseded)
const all = combine(crossLanguage, groups.paraphrase, groups.exact, scopeAndVersion)
assert.equal(all.count, search.answerable)
assert.deepEqual(all.hits, search.topFive)
assert.equal(search.cutoff, 5)
assert.equal(checkout.checks, checkout.afterTransfer)
export const discrepancies = combine(checkout.missing, checkout.different)
assert.equal(checkout.checks * checkout.paths, checkout.unchanged + discrepancies.count)
assert.equal(discrepancies.hits[1], discrepancies.count)

// The public-file check works before dependencies are installed. Opt in to a fresh native run.
if (process.argv.includes('--verify-search')) {
  const output = execFileSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      'tests/retrieval-quality.test.ts',
      '--maxWorkers=1',
      '--silent=false',
    ],
    { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', MEMROVA_REQUIRE_RETRIEVAL_VECTORS: '1' } },
  )
  const line = output.split(/\r?\n/).find((s) => s.startsWith('{"corpusVersion"'))
  assert(line, 'Retrieval report missing')
  const result = JSON.parse(line)
  assert.equal(result.corpusVersion, search.corpus)
  assert.equal(result.cutoff, search.cutoff)
  assert.equal(result.stats.notes, search.notes)
  for (const [i, mode] of [result.fts, result.hybrid].entries()) {
    const { overall, byGroup } = mode
    assert.equal(overall.answerable, search.answerable)
    assert.equal(overall.noAnswer, search.noAnswer)
    assert.equal(overall.noAnswerWithResults, search.withResults[i])
    assert.equal(overall.answerable - overall.top1Wrong, search.first[i])
    assert.equal(overall.answerable - overall.missed, search.topFive[i])
    for (const [key, row] of Object.entries(groups)) {
      assert.equal(byGroup[key].answerable, row.count, key)
      assert.equal(byGroup[key].answerable - byGroup[key].missed, row.hits[i], key)
    }
  }
  // The benchmark lists rank errors and omits clean first-place hits.
  const exception = (mode, id) => mode.cases.find((row) => row.id === id)
  assert.equal(exception(result.fts, 'N06').results, 0)
  assert.equal(exception(result.hybrid, 'N06'), undefined)
  assert.equal(exception(result.fts, 'R07').firstRank, 0)
  assert.equal(exception(result.hybrid, 'R07').firstRank, 2)
  console.log('Search chart matches the current lexical and hybrid retrieval run.')
}
