# Database storage history

Analytics shows up to 30 calendar days of measurements for the selected global or project database. Each point is the byte length of the SQLite database file plus its write-ahead log (WAL) at the sampled moment. The chart uses UTC dates. Its daily table gives exact byte counts and marks days without measurements as **No data**. Provider tokens and cost have separate fields.

The first successful sync push or knowledge write for an active stream schedules its sample for the UTC day. Opening Analytics can also schedule the sample. This is a point-in-time measurement, so file growth or a checkpoint later on the same day appears in a subsequent sample. A database's free pages and the retained WAL can contribute to its file length. Backups, temporary SQLite files, device caches, and storage outside that database have separate lifecycles.

The server uses asynchronous filesystem work and accepts up to 16 simultaneous measurements. It measures only the selected database and leaves a gap for an unobserved, overloaded, or unavailable day. A later request can schedule an observation when capacity is available. If the main file changes size during sampling, the server retries the observation once. SQLite's shared-memory file stays outside this measure.

Each database keeps one private `*.storage-history.json` file with a file identity and same-day-deduplicated byte counts. The server discards dates outside the reporting window when it records the next sample. Atomic replacement uses one staging file for the database. A corrupt, oversized, foreign or non-regular history file leaves the current measurement available to Analytics. An inaccessible or changed database can leave a gap.

Storage history stays with the measured server files. Standard archive, restore, export and transfer operations carry the application database data. A fresh restore or a replacement database file starts a new measurement series for that database. Measurements refer to a physical copy, so separately restored copies can have different file lengths.

```sh
pnpm exec vitest run tests/storage-history.test.ts tests/analytics.test.ts
pnpm build
pnpm build:web
node tests/web-storage.mjs
```

The backend tests use temporary SQLite databases, real WAL growth and an encrypted backup and recovery. The Chromium test uses a disposable loopback server and checks owner access, restart, projects and global scope, gaps, keyboard access to the table, Russian and English, and three viewport widths.
