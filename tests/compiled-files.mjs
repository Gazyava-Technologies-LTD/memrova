import { existsSync, readdirSync } from 'node:fs'
import { sep } from 'node:path'

// TypeScript leaves old outputs behind after a source file is renamed or removed.
export function checkCompiledFiles(paths, present = existsSync) {
  for (const path of paths) {
    if (path.startsWith('dist/apps/web/dist/')) continue
    const source = /^dist\/((?:apps|packages)\/.+?)\.(?:d\.ts|js)$/.exec(path)
    if (source && !present(source[1] + '.ts')) {
      throw new Error(
        'Missing TypeScript source for ' + path + '. Rebuild in a clean checkout before packing.',
      )
    }
  }
}

if (import.meta.main) {
  const paths = readdirSync('dist', { recursive: true }).map((name) => 'dist/' + name.split(sep).join('/'))
  checkCompiledFiles(paths)
}
