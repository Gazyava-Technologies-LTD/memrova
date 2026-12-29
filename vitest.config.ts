import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { configDefaults, defineConfig } from 'vitest/config'

// The OS may return an 8.3 alias on Windows or /var instead of /private/var on macOS.
// Start fixtures at a canonical root. Tests can still create aliases inside that root.
const scratch = realpathSync.native(tmpdir())
const windows = process.platform === 'win32'
export default defineConfig({
  test: {
    // Local profiles, package stores and previous release checkouts can live under this root.
    exclude: [...configDefaults.exclude, '**/.memrova/**'],
    env: windows ? { TEMP: scratch, TMP: scratch } : { TMPDIR: scratch },
    // Concurrent FULL-synchronous SQLite fixtures can stall unrelated flushes on Windows.
    fileParallelism: !windows,
  },
})
