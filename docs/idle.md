# T17 Linux idle process measurement

The two foreground device services and their server ran for ten minutes after indexing. The scenario uses disposable credentials, an independent D-Bus session, GNOME Keyring Secret Service, loopback HTTP, and two synthetic checkouts. The source during the measured run was `535ed9771fa9d1edebca66d2d725cd0b28d2c0d4` with the idle test scripts overlaid.

## Reproduction

Run on Linux with Node.js 24.22.3, pnpm 11.25.0, Git, D-Bus, GNOME Keyring and Python with `pexpect`. The shell harness creates and discards its own HOME, XDG directories, and Secret Service session.

```sh
pnpm install --frozen-lockfile --offline
pnpm build
MEMROVA_IDLE=1 sh tests/devices-linux.sh
```

The recorded run used an isolated `git archive` of the preceding revision and a local wrapper that supplied `PATH` and `LD_LIBRARY_PATH` for GNOME Keyring 48.0. All installation and build steps finished before the fixture started. The opt-in mode uses the usual two-device setup and transfer test, then inserts one memory, waits for local vector indexing on both devices, and runs the normal server indexing job. The outboxes are empty. Sampling starts five seconds after those checks. The idle sampler starts only when `MEMROVA_IDLE=1` is set.

The host reported Debian 13 on Linux 6.18.64 x86-64, an AMD EPYC 9V45 processor with five logical CPUs visible, a cgroup quota of four CPU equivalents, and a 16 GiB memory limit. Node.js was 24.22.3, SQLite 3.54.1, sqlite-vec 0.1.9, and D-Bus 1.16.2. The HTTPS and web panel options were off. The archive contained three short synthetic messages in each store, from 12 to 70 UTF-8 bytes with a mean of 32.67. Each store had one 75-dimensional `memrova-ru-en-concepts-v1` vector of 300 bytes. The server's project database file was 172,032 bytes. The cache files for A and B were 167,936 and 143,360 bytes. These sizes exclude WAL and SHM sidecar files.

## Method

The observer reads Linux `/proc/<pid>/stat` about once per second. It samples the server, each device daemon, and each process's live descendants. RSS is the sum of resident pages within each tree. The reported average and peak use the sampled sums. That includes shared pages in each process's RSS and can miss the RSS of a child that starts and exits between samples.

CPU is the change in user and system ticks over the full monotonic interval. The total includes live descendants and CPU for waited children from the Linux child counters. Percentages use one logical CPU as 100%. The report lists root and child CPU separately. The shared D-Bus and GNOME Keyring processes are measured independently of the three application trees.

## Baseline results

The measured run started at 21:53 UTC on December 26, 2026. `MEMROVA_IDLE=1 PYTHONUNBUFFERED=1 sh /tmp/mrv-devices.sh` returned exit code 0 after 600.011 seconds and 601 samples. The kernel reported 100 clock ticks per second and 4 KiB pages.

| Process tree         | Mean CPU (% of one CPU) | Root CPU (s) | Child CPU (s) | Mean RSS (KiB) | Peak RSS (KiB) | Peak sampled child RSS (KiB) |
| -------------------- | ----------------------: | -----------: | ------------: | -------------: | -------------: | ---------------------------: |
| Server               |                   0.682 |         4.09 |          0.00 |       70,671.2 |         80,292 |                            0 |
| Device A             |                   1.208 |         6.28 |          0.97 |       78,038.3 |         83,116 |                            0 |
| Device B             |                   0.932 |         4.65 |          0.94 |       77,162.0 |         82,344 |                        1,152 |
| Shared D-Bus         |                   0.000 |         0.00 |          0.00 |        2,048.0 |          2,048 |                            0 |
| Shared GNOME Keyring |                   0.000 |         0.00 |          0.00 |        3,476.0 |          3,476 |                            0 |

Both devices met the 100 MB RSS target, and the server met the 250 MB RSS target. Device B met the mean CPU target below 1%. Device A exceeded it by 0.208 percentage points, with about 1.047% from the root process and 0.162% from children. A ran the local transcript watcher and automatic checkpoint support. Their individual CPU contributions remain unmeasured. For A, waited children accrued 0.97 CPU seconds. All its child RSS samples were zero. Both shared services reported zero CPU at kernel tick resolution.

The same isolated build also passed the ordinary device harness with both `MEMROVA_IDLE` and `MEMROVA_BENCHMARK` unset. Its output had no idle measurement.

## Repeat after reducing idle work

The second run used the daemon sources from `a8ee81c`, staged in a separate checkout built with the same frozen dependencies. Its event listener reconciles immediately when a stream connects or drops. An open, greeted stream uses a ten-second fallback poll. The transcript watcher avoids rewriting a fully consumed, unchanged checkpoint. Both devices still performed the same initial transfer and indexing steps. The cache for A was 176,128 bytes. The message and vector counts and the other database file sizes were unchanged.

The repeat started at 22:06 UTC on December 26, 2026 with the same command, host, small corpus and sampling method. The harness exited with code 0 after 600.006 seconds and 601 samples. Unrelated development tasks were active on this shared host.

| Process tree | Mean CPU (% of one CPU) | Root CPU (s) | Child CPU (s) | Mean RSS (KiB) | Peak RSS (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Server | 0.437 | 2.62 | 0.00 | 66,349.5 | 76,560 |
| Device A | 0.642 | 3.69 | 0.16 | 75,068.5 | 82,380 |
| Device B | 0.333 | 1.83 | 0.17 | 74,039.5 | 80,396 |
| Shared D-Bus | 0.000 | 0.00 | 0.00 | 2,048.0 | 2,048 |
| Shared GNOME Keyring | 0.000 | 0.00 | 0.00 | 3,476.0 | 3,476 |

Both devices now met the mean CPU and sampled RSS targets. Server RSS also met its target. Sampled child RSS was zero for all trees. Short-lived children still contributed to CPU. The [separate delivery test](validation.md#delivery-with-a-slower-idle-poll) measured 150.84 ms p95 with working SSE.

## Limits

This measures the idle part of T17 with a small synthetic dataset, local loopback networking, and one offline concept vector in each database. The application still performs its usual idle synchronization and watch work. This was a shared Linux environment with a configured CPU quota and memory limit. The 2 vCPU/2 GiB and 1 vCPU/512 MiB VPS profiles, real network latency, external AI models, and idle operation with a million-message archive require separate measurements.
