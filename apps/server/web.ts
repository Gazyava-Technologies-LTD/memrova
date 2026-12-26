import { readFileSync, readdirSync } from 'node:fs'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance } from 'fastify'

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}
export function panel(app: FastifyInstance) {
  const root = fileURLToPath(new URL('../web/dist/', import.meta.url))
  const paths = new Set<string>()
  function walk(prefix: string) {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(prefix + entry.name + '/')
      else if (entry.isFile()) {
        const name = prefix + entry.name
        const type = mime[extname(name)]
        if (!type) continue
        const path = name === 'index.html' ? '/' : '/' + name
        paths.add(path)
        app.get(path, async (_, reply) => {
          reply
            .header('Referrer-Policy', 'no-referrer')
            .header('X-Content-Type-Options', 'nosniff')
            .header(
              'Content-Security-Policy',
              "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
            )
          return reply.type(type).send(readFileSync(join(root, name)))
        })
      }
    }
  }
  walk('')
  if (!paths.has('/')) throw new Error('Build the web panel first')
  return paths
}
