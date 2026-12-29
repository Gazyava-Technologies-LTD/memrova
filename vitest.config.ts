import { defineConfig } from 'vitest/config'

// Concurrent FULL-synchronous SQLite fixtures on Windows can spend the
// entire test deadline waiting for unrelated flushes on the same volume.
// Keep per-test deadlines and concurrency inside each scenario unchanged.
export default defineConfig({
  test: process.platform === 'win32' ? { fileParallelism: false } : {},
})
