import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'

// A browser checks the worker script for updates even when only the panel bundle changed.
const versionShell = {
  name: 'memrova-version-shell',
  apply: 'build',
  writeBundle({ dir }) {
    const path = join(dir, 'memrova-sw.js')
    const source = readFileSync(path, 'utf8')
    const marker = '__MEMROVA_SHELL_REVISION__'
    if (!source.includes(marker)) throw new Error('Missing shell revision marker')
    const revision = createHash('sha256').update(source)
    // Vite includes the content hashes of the JS and CSS entry points in index.html.
    for (const asset of ['index.html', 'memrova.webmanifest', 'memrova.svg']) {
      revision.update(readFileSync(join(dir, asset)))
    }
    writeFileSync(path, source.replace(marker, revision.digest('hex')))
  },
}

export default defineConfig({
  plugins: [tailwindcss(), versionShell],
  server: { proxy: { '/v1': 'http://127.0.0.1:3917', '/health': 'http://127.0.0.1:3917' } },
})
