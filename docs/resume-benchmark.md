# Task resumption benchmarks

The README covers [searching for a decision](retrieval-quality.md) and [checking a second checkout](#checking-a-second-checkout). The timing experiment below starts with the records already prepared. [Reproduce the README charts](#reproducing-the-readme-charts).

## Reading a prepared record

On 29 December 2026 we ran **12 fresh Codex CLI sessions** with GPT-6.2 Sol at medium reasoning effort. Each session received one synthetic English task and one prepared record. All 12 answers matched all five expected fields. A short handoff took the fewest input tokens. The ADR set had the lowest median time and the slowest individual run.

## What was compared

The shared step is reading information that already exists. The experiment excludes creating the records, user interview time, file discovery, indexing, sync and hook execution. It does not measure the total cost of using a skill or running a server.

| Record | What the model read |
| --- | --- |
| Memrova | A Local Only packet for an explicit checkpoint. The production context builder compared a saved file fingerprint with a synthetic checkout missing the file. The packet retained the warning, source references, reported test and Git metadata. |
| ADR + glossary | A short architecture decision, two terms and a work note with the test and missing path. This models documents that could follow [grill-with-docs](https://github.com/mattpocock/skills/blob/558baad362af1352fb24c7998d758ba15ed8d581/skills/engineering/grill-with-docs/SKILL.md), which combines [grilling](https://github.com/mattpocock/skills/blob/558baad362af1352fb24c7998d758ba15ed8d581/skills/productivity/grilling/SKILL.md) and [domain modeling](https://github.com/mattpocock/skills/blob/558baad362af1352fb24c7998d758ba15ed8d581/skills/engineering/domain-modeling/SKILL.md). |
| handoff | A dated note with a reminder to check the branch, the decision and the next step, modeled on [handoff](https://github.com/mattpocock/skills/blob/558baad362af1352fb24c7998d758ba15ed8d581/skills/productivity/handoff/SKILL.md). |
| Full chat | Ten synthetic user and assistant messages, including a final summary. Each conversation is short, between 299 and 314 record tokens. |

We wrote the comparison records ourselves. Neither third-party skill ran in the timed sessions. The ADR and glossary would not usually contain every test result, so their work note supplies the same facts as the other inputs. Only the Memrova packet derives the file warning from the supplied checkout state. The underlying [live handoff test](acceptance-recheck.md#live-task-transfer) exercises a different scenario.

## Measurements

The first chart separates record text from total input. We counted record tokens with `o200k_base` using `js-tiktoken` 1.0.21. Codex reported total input, the cached portion and output separately. The question, response schema and client overhead added the same 12,273 input tokens in every trial. The cache hit belongs to trial 9. Cached tokens are included in total input. The second chart shows the median and maximum on the same nine-second scale.

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="./images/resume-tokens.en.mobile.svg">
    <img src="./images/resume-tokens.en.svg" width="100%" alt="Record tokens and total input for three tasks. Memrova 847 and 37,666, ADR and glossary 327 and 37,146, short note 256 and 37,075, chat 912 and 37,731.">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="./images/resume-time.en.mobile.svg">
    <img src="./images/resume-time.en.svg" width="100%" alt="Median and slowest run in seconds. Memrova 4.811 and 4.869, ADR and glossary 4.340 and 8.919, short note 4.801 and 5.436, chat 4.807 and 5.120.">
  </picture>
</p>

<details>
<summary>Графики токенов и времени на русском</summary>

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="./images/resume-tokens.ru.mobile.svg">
    <img src="./images/resume-tokens.ru.svg" width="100%" alt="Токены в тексте и полный ввод за три задачи. Memrova 847 и 37 666, ADR со словарём 327 и 37 146, заметка 256 и 37 075, чат 912 и 37 731.">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(max-width: 720px)" srcset="./images/resume-time.ru.mobile.svg">
    <img src="./images/resume-time.ru.svg" width="100%" alt="Медиана и максимум в секундах. Memrova 4,811 и 4,869, ADR со словарём 4,340 и 8,919, заметка 4,801 и 5,436, чат 4,807 и 5,120.">
  </picture>
</p>

</details>

| Format | Record tokens | Total input | Of which cached | Output | Median seconds | Range in seconds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Memrova | 847 | 37,666 | 0 | 143 | 4.811 | 4.135–4.869 |
| ADR + glossary | 327 | 37,146 | 0 | 127 | 4.340 | 4.283–8.919 |
| handoff | 256 | 37,075 | 10,496 | 127 | 4.801 | 4.249–5.436 |
| Full chat | 912 | 37,731 | 0 | 159 | 4.807 | 4.314–5.120 |

**Input cost at a single rate.** Across three tasks Memrova used 65 fewer input tokens than full chat, 520 more than the ADR set and 591 more than handoff. The 65-token reduction is 7.1% of the chat records and 0.17% of the complete chat inputs. No API billing was involved. These figures cannot predict a subscription limit or a cash saving.

For a service with prices per million tokens, estimate the model charge as `((input − cached) × input price + cached × cache price + output × output price) / 1,000,000`. Use the actual rates for the model and date. We did not assume a rate for cached tokens or output.

**Timing.** We measured wall time from spawning each isolated CLI process to its exit with a complete structured answer. This includes process startup, the network and generation. The first run took 8.919 seconds and is included. Each method has three observations, one per task. The intervals overlap. A 4 ms gap between the Memrova and chat medians does not establish a meaningful speed difference.

## Trial order

| Run | Task | Format | Record tokens | Input | Cached | Output | Seconds | Correct |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | export | ADR + glossary | 103 | 12,376 | 0 | 42 | 8.919 | 5/5 |
| 2 | export | Memrova | 282 | 12,555 | 0 | 42 | 4.811 | 5/5 |
| 3 | export | Full chat | 314 | 12,587 | 0 | 42 | 4.314 | 5/5 |
| 4 | export | handoff | 81 | 12,354 | 0 | 42 | 5.436 | 5/5 |
| 5 | sync | Memrova | 292 | 12,565 | 0 | 44 | 4.135 | 5/5 |
| 6 | sync | Full chat | 299 | 12,572 | 0 | 60 | 4.807 | 5/5 |
| 7 | sync | handoff | 92 | 12,365 | 0 | 44 | 4.249 | 5/5 |
| 8 | sync | ADR + glossary | 115 | 12,388 | 0 | 44 | 4.340 | 5/5 |
| 9 | search | handoff | 83 | 12,356 | 10,496 | 41 | 4.801 | 5/5 |
| 10 | search | ADR + glossary | 109 | 12,382 | 0 | 41 | 4.283 | 5/5 |
| 11 | search | Full chat | 299 | 12,572 | 0 | 57 | 5.120 | 5/5 |
| 12 | search | Memrova | 273 | 12,546 | 0 | 57 | 4.869 | 5/5 |

## Reproduction

The [cases and scoring fields](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/resume-benchmark/cases.mjs) cover streaming export, sync after a lost receipt and search without vectors. The model had to return the exact selected implementation, rejected alternative, passing test, next test and missing file path. Each answer was scored by string equality. No model judged the responses. Finding five identifiers does not establish that the agent can safely complete the underlying implementation.

From a checkout with the pinned Node and pnpm versions and frozen dependencies, run the following offline checks. The [fixture builder](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/resume-benchmark/prepare.mjs) creates a fresh SQLite database in memory, saves an explicit handoff and prepares context. It replaces only the random packet ID with a deterministic UUID. The checksum covers all prompts, their order and the schema. The [chart generator](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/resume-benchmark/charts.mjs) reads the [recorded measurements](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/resume-benchmark/measurements.json).

```sh
pnpm build
node tests/resume-benchmark/prepare.mjs --check
node tests/resume-benchmark/charts.mjs
```

Omit `--check` to print the prompts and JSON schema. For record counts, encode the portion of each prompt after its first blank line. To regenerate all localized SVGs, pass `--write` to the chart generator. None of these commands calls a model.

The live run used Codex CLI 0.172.0-alpha.2 on Linux x64 under WSL2. Each prompt went through standard input to a fresh `codex exec` process in an empty read-only workspace. We used `gpt-6.2-sol`, medium effort, ChatGPT sign-in, JSON events, the shared output schema, ephemeral mode and no user configuration. Hooks, shell, apps, plugins, web search, memory and delegation were disabled. Each process produced one answer with no tool calls. All 12 runs are included in order. A fresh live run would consume a model allowance.

## Checking a second checkout

The [file test](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/resume-benchmark/checkout.mjs) uses two temporary Git repositories on the same branch and commit. The sender has 12 small, untracked TypeScript files. The collector reads two synthetic Claude Code messages and saves an automatic checkpoint. The production sync code moves the checkpoint through a third, in-process database to the receiver. The test reads the file warnings from the actual startup packet. No model or remote server participates.

Each of 12 transfers omits one file, substitutes an older version of another with exactly the same byte length and copies the other ten unchanged. The roles rotate, so every path is missing once and outdated once. We verify the ground truth by comparing bytes with the originals.

| What the receiver checks | Missing files found | Different versions found | False alarms on identical pairs |
| --- | ---: | ---: | ---: |
| Every expected path exists | 12/12 | 0/12 | 0/120 |
| Memrova startup packet | 12/12 | 12/12 | 0/120 |

All 12 follow-up checks returned an empty review list after both original files were restored. Switching to an unrelated branch produced no active task.

A list of paths alone cannot distinguish versions. A reviewer with the originals or saved checksums can also detect both problems. Memrova keeps fingerprints with the checkpoint and tells the next agent which files need review. It does not copy files, judge which version is correct or guarantee that the agent acts on a warning. The test measures detection on a fixed set of examples. It does not measure time saved or the frequency of incomplete transfers.

Automatic discovery collects up to 128 permitted paths. Fingerprinting requires a readable regular file of at most 4 MiB at a permitted path. A file that cannot be read can appear missing or unconfirmed. The packet has a size limit. Both warnings fit in each test run.

## Reproducing the README charts

The [search benchmark](retrieval-quality.md) uses the same labelled corpus for both Memrova modes. The chart groups the two translation directions together (10/10 and 8/10 hybrid hits) and combines the project and revision controls (6 and 7 queries). The examples in the English and Russian READMEs are N06 and R07. A hit means that at least one labelled source appeared in the first five results. It says nothing about whether an agent answered correctly. Hybrid search also returned more unrelated entries across the full corpus, 163 versus 103.

Run these checks at the repository root with the pinned dependencies, Git and sqlite-vec available. The file test and the optional fresh search run compare results against the [chart data](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/resume-benchmark/workflow.json).

```sh
pnpm build
node tests/resume-benchmark/checkout.mjs
node tests/resume-benchmark/charts.mjs --verify-search
```

The default chart check needs only Node. It verifies all four figures in English and Russian at both widths against the saved measurements.
