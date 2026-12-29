import { posix } from 'node:path'

const source = 'https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/'

// Both checks use the same local Markdown links. A file linked explicitly on
// GitHub must exist in the checkout but can be omitted from the npm archive.
export function* documentLinks(path, prose, packaged = false) {
  for (const match of prose.matchAll(/\]\(([^)\s]+)\)|(?:href|src|srcset)="([^"]+)"/g)) {
    const url = match[1] ?? match[2]
    const repository = url.startsWith(source)
    if (/^(?:https?:|mailto:)/i.test(url) && (!repository || packaged)) continue
    const [file, fragment] = (repository ? url.slice(source.length) : url).split('#')
    const target = decodeURIComponent(file.split('?')[0])
    const resolved = target ? posix.join(repository ? '.' : posix.dirname(path), target) : path
    yield { resolved, fragment }
  }
}
