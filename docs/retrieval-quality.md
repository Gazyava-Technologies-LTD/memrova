# T14 retrieval quality

[Corpus 2.0.0](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/fixtures/retrieval-v2.ts) contains 61 distinct information needs written and labelled by hand. There are 53 answerable queries, eight deliberately unanswerable queries, 26 Russian queries and 35 English queries. Seventy synthetic notes describe two similar projects. The benchmark stores a separate archived message for each note and uses production writes to stage a superseded revision, an unresolved sync conflict, a deletion and a source correction.

The fixture includes sibling branches, worktrees, device scopes, an expired note and a note scoped through its original evidence. The test indexes the closed areas under their permitted profiles before querying from the selected project, branch, worktree and device. It counts every returned result from a closed area or the wrong revision and checks that every returned citation resolves to the expected archived message. Additional assertions confirm that the closed records are retrievable under their matching scopes.

Run from the repository root with Node 24.22.3 and the frozen pnpm lockfile.

```sh
pnpm typecheck
MEMROVA_REQUIRE_RETRIEVAL_VECTORS=1 pnpm exec vitest run tests/retrieval-quality.test.ts --maxWorkers=1 --silent=false
pnpm exec vitest run tests/memory-search.test.ts tests/memory.test.ts tests/knowledge-validation.test.ts tests/consolidation.test.ts tests/context-export.test.ts tests/graph.test.ts tests/sdk.test.ts tests/mcp.test.ts --maxWorkers=1
```

The benchmark runs the same queries and scopes through production memory search with FTS5 alone and with the local embedding model enabled. Hybrid results can include a lexical-only lookup when that per-query path applies. The JSON record reports engine versions, active rows, vector size, scores by group and query language, and the IDs associated with misses, rank errors, unsupported candidates and access errors. Keep that record with the tested Git revision. The explicit environment flag requires sqlite-vec. Without it, an unavailable extension produces a valid lexical run and a null hybrid report.

Hit@5 is the fraction of answerable queries with at least one labelled result in the first five. Recall@5 averages the fraction of labelled sources retrieved per answerable query, so a query requiring two sources can earn half credit. MRR@5 averages the reciprocal rank of the first labelled result, with a zero for misses. Top-one errors include misses and valid results placed below rank one. Candidates for unanswerable queries are recorded separately. An exact match on an identifier proves the identifier was mentioned.

## Measured results

The recorded run used Windows x64 10.0.19045 on an Intel Core i7-9700K, Node 24.22.3, Vitest 5.1.2, SQLite 3.54.1 and sqlite-vec 0.1.9. The in-memory database held 70 active archive messages, 68 FTS rows and 66 vectors for the 75-dimensional `memrova-ru-en-concepts-v1` model. The vector payloads occupied 19,800 bytes. Original note messages ranged from 49 to 198 UTF-8 bytes with a median of 111.

The revised benchmark and TypeScript check exited with status 0. The combined Windows regression run, which also included `tests/index-work.test.ts`, passed 48 tests and skipped the Unix-socket MCP test. Its exit status was 0.

| Search                     | Hit@5 | Recall@5 |  MRR@5 | Wrong at rank 1 | Unanswerable with candidates | Closed results | Broken citations |
| -------------------------- | ----: | -------: | -----: | --------------: | ---------------------------: | -------------: | ---------------: |
| FTS5, baseline `7711624`   | 29/53 |   53.77% | 0.4072 |              38 |                          7/8 |              0 |                0 |
| Hybrid, baseline `7711624` | 48/53 |   90.57% | 0.5899 |              32 |                          7/8 |              0 |                0 |
| FTS5, revised              | 29/53 |   54.72% | 0.4969 |              29 |                          3/8 |              0 |                0 |
| Hybrid, revised            | 50/53 |   94.34% | 0.7327 |              22 |                          4/8 |              0 |                0 |

The baseline measurement printed these metrics before the new path regression assertion failed. Its query returned nine unrelated candidates with the correct path ranked second. The revised path looks up a whole technical identifier or path and verifies it against the memory body. It filters common Russian and English function words out of ordinary lexical queries. Fusion gives higher cosine similarities additional weight alongside reciprocal ranks. The fixture and labels were fixed before applying these changes. The model was unchanged. The revised hybrid pass used vector results in 40 of 61 queries and met the preliminary 90% Hit@5 target. The test now checks that target, citation integrity, scope and hybrid MRR relative to lexical MRR.

| Group                                          | Queries | FTS Recall@5 | FTS MRR@5 | FTS misses / top-one errors | Hybrid Recall@5 | Hybrid MRR@5 | Hybrid misses / top-one errors |
| ---------------------------------------------- | ------: | -----------: | --------: | --------------------------: | --------------: | -----------: | -----------------------------: |
| Exact errors, paths and identifiers            |      10 |         100% |    1.0000 |                       0 / 0 |            100% |       1.0000 |                          0 / 0 |
| Same-language paraphrases                      |      10 |          60% |    0.5000 |                       4 / 6 |             90% |       0.7167 |                          1 / 4 |
| Russian query, English evidence                |      10 |           0% |    0.0000 |                     10 / 10 |            100% |       0.5417 |                          0 / 8 |
| English query, Russian evidence                |      10 |           0% |    0.0000 |                     10 / 10 |             80% |       0.4250 |                          2 / 8 |
| Similar projects and closed scopes             |       6 |         100% |    1.0000 |                       0 / 0 |            100% |       0.9167 |                          0 / 1 |
| Superseded, conflicted or unavailable evidence |       7 |         100% |    0.7619 |                       0 / 3 |            100% |       0.9286 |                          0 / 1 |
| Unanswerable                                   |       8 |            — |         — |         3/8 with candidates |               — |            — |            4/8 with candidates |

Hybrid missed `P09`, where wording about a network interruption before acknowledgement has weak lexical overlap with the receipt policy. It also missed `N03` and `N09`. The English budget question retrieved several other policies with a limit, and the English transcript question retrieved other search or archive notes.

The hard negatives expose the difference between retrieving a reference and answering a question. Both paths find the known identifier in `U03` but the statement only describes a fixed sampling fraction. `U04` returns unrelated status and export material while the requested schedule stays in the other project. `U07` matches the correct upload topic but no note records the retry delay. The hybrid path returns general budget notes for `U08`, which asks about splitting an invoice across currencies. These four queries have zero supporting evidence in the selected area.

The benchmark uses a small synthetic corpus and the local software vocabulary model. It measures candidate retrieval. A production model interpreting or abstaining from answering these queries requires a separate evaluation. The existing [HTTP knowledge checks](knowledge-validation.md) cover the small-window and repeated-summary parts of T14. The retrieval corpus does not exercise the panel, an external provider, two physical hosts or the large-index latency targets.
