import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const digest = (value) => createHash('sha256').update(value).digest('hex')

export function seed(home, project, { connect, file }, { applyOwner }) {
  const stream = 'project:' + project
  const { db } = connect(file(home, project))
  try {
    for (const [seq, label] of ['retain', 'purge'].entries()) {
      const id = digest(label)
      const result = applyOwner(db, stream, {
        type: 'message.put',
        entity_id: id,
        op_id: label,
        base_rev: null,
        payload: {
          id,
          conversation_id: digest('session'),
          native_key: id,
          native_id: id,
          source: 'codex',
          profile: 'fixture',
          branch: 'main',
          seq: seq + 1,
          role: 'user',
          kind: 'text',
          origin_type: 'log',
          occurred_at: new Date().toISOString(),
          redacted_text: label,
        },
      })
      assert.equal(result.outcome, 'applied')
    }
  } finally {
    db.close()
  }
}

// Each package switch needs a new process so the previous installation cannot satisfy an import.
if (import.meta.main) {
  assert.match(resolve('..'), /[\\/]memrova-pack-[\w-]+$/)
  assert.equal(resolve('.'), resolve('../consumer'))
  const operation = process.argv[2]
  assert(['seed', 'erase'].includes(operation))
  const home = resolve('../transition')
  const project = 'notes'
  const modules = resolve('node_modules/memrova/dist/packages')
  const database = await import(pathToFileURL(join(modules, 'database/index.js')).href)
  const sync = await import(pathToFileURL(join(modules, 'sync/index.js')).href)
  if (operation === 'seed') seed(home, project, database, sync)
  else {
    using db = database.connect(database.file(home, project)).db
    const id = digest('purge')
    assert.deepEqual(sync.deleteEntity(db, 'project:' + project, id).entity_ids, [id])
  }
}
