# Knowledge validation on local HTTP

The fixture starts the production Fastify app on an ephemeral loopback port with temporary SQLite databases. Two independently paired devices use `memrova/sdk` bearer authentication. An owner client creates the streams and the locked instruction, and revokes one device. The archive, mutations, retrieval, context, pagination, and sync use the regular HTTP routes.

```sh
pnpm typecheck
pnpm build
pnpm exec vitest run tests/knowledge-validation.test.ts tests/memory-budget.test.ts tests/memory.test.ts tests/memory-search.test.ts tests/consolidation.test.ts tests/sdk.test.ts --silent=false
```

## Observed results

| Check                               | Result                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T09, instruction-like quote         | A quote containing a closing context tag stayed inside the JSON-escaped historical data. The packet contained one real closing tag and an instruction to treat the content as quoted data.                                                                                                                                                                           |
| T09, lock and revocation            | A device could neither create owner authority nor edit the locked instruction. Its only revision kept the original text, owner status and lock. The revoked device's pull and write requests returned 401. The other device kept its access.                                                                                                                         |
| T14, sources and repeated summaries | Both original messages resolved through their conversation endpoints. Three rounds archived a copy with the context tag removed. All six attempts to derive memory from copied context or a tagged packet were rejected. Reprocessing the valid original assertion three times returned the existing canonical fact at revision 2. The handoff stayed at revision 1. |
| T14, scope and window               | The packet excluded memories restricted to the other project, branch, or device. Supplying another device ID in the body did not change the requesting device's scope. A remaining window of 850 with a reserve of 200 produced 590 UTF-8 bytes against a budget of 650. A zero remaining budget produced an empty packet.                                           |
| T15, shared reservation             | Device A reserved 7 fixture units against a daily ceiling of 10. A request from B on a separate SQLite connection was denied while A's adapter was pending. A settled at 3 units.                                                                                                                                                                                    |
| T15, key availability and deadline  | The empty credential fixture returned `unavailable` without a dispatch or reservation. A 15 ms adapter deadline fired once. In the recorded run, its HTTP request took 18 ms. The timed-out call retained 7 units, bringing the ledger total to 10. Its operation ID could not be dispatched again.                                                                  |
| T15, archive availability           | Native HTTP push, pull and FTS succeeded during the pending call and after the timeout. Each of the two test messages arrived in the receiving device's pull.                                                                                                                                                                                                        |

Before the deadline fix, the unit and HTTP tests observed a call returning `settled` when an abort handler resolved the adapter promise. The timeout now rejects the race before invoking cancellation. The regression checks an `unknown` outcome with the full reservation retained.

## Scope

T15 registers test-only handlers that invoke the internal budget gate with process-local synthetic callbacks. Both handlers use separate SQLite connections to the same global database file. The callbacks have no remote transport and receive no provider credentials. Cost figures are synthetic ledger units. The timeout measurement includes loopback HTTP overhead and varies by run. Provider-specific authentication, billing reconciliation, external cancellation, and live-model behavior remain outside this check.

T09 verifies structured quotes, auth, and persisted policy. The fixture has no model interpreting the historical text. Scope checks exercise context selection. Paired clients access the owner's archive under the single-owner model. T14 covers the stated fixtures and the local synthetic retrieval corpus from `memory-search.test.ts`.
