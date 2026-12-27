import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import { appearance, appearanceUpdate } from '../../packages/core/appearance.js'
import { transaction } from '../../packages/database/index.js'
import { SyncError } from '../../packages/sync/protocol.js'

export function appearanceRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  owner: (req: FastifyRequest) => void,
) {
  // Like web_access, preferences belong to the current owner. Restore clears both.
  db.exec(`CREATE TABLE IF NOT EXISTS web_appearance(
    owner INTEGER PRIMARY KEY REFERENCES owner(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, settings TEXT NOT NULL
  ) STRICT`)
  function current() {
    const row = db.prepare('SELECT revision, settings FROM web_appearance WHERE owner=1').get()
    return row
      ? { revision: Number(row.revision), settings: appearance.parse(JSON.parse(String(row.settings))) }
      : { revision: 0, settings: null }
  }
  app.get('/v1/appearance', async (req) => {
    owner(req)
    return current()
  })
  app.post('/v1/appearance', { bodyLimit: 4096 }, async (req) => {
    owner(req)
    const { revision, settings } = appearanceUpdate.parse(req.body)
    return transaction(db, () => {
      const previous = current()
      const json = JSON.stringify(settings)
      // Allow safe retries when the response to a committed edit was lost.
      if (JSON.stringify(previous.settings) === json) return previous
      if (previous.revision !== revision) throw new SyncError(409, 'appearance_changed')
      db.prepare(
        `INSERT INTO web_appearance VALUES(1,?,?)
        ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,settings=excluded.settings`,
      ).run(revision + 1, json)
      return { revision: revision + 1, settings }
    })
  })
}
