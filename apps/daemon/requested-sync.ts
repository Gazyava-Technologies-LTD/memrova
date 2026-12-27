import type { DatabaseSync } from 'node:sqlite'
import { ApiError, type Client } from '../../packages/sdk/index.js'
import { sync } from '../../packages/sync/index.js'

// Keep the normal sync loop authoritative. An SSE hint only wakes that loop.
// The final pull cursor is not acknowledged until the local transaction commits.
export async function syncWithRequests(db: DatabaseSync, stream: string, client: Client) {
  let final: Awaited<ReturnType<Client['pullForSync']>> | undefined
  const result = await sync(db, stream, {
    push: (batch) => client.push(batch),
    async pull(input) {
      final = await client.pullForSync(input)
      return final.page
    },
  })
  if (final?.request && !final.page.more && !result.pending) {
    try {
      await client.ackSync({
        id: final.request,
        stream,
        epoch: final.page.epoch,
        cursor: final.page.cursor,
        conflicts: result.conflicts,
        rejected: result.rejected,
      })
    } catch (error) {
      // Expired or superseded commands must not stop ordinary reconciliation.
      if (!(error instanceof ApiError && [404, 409].includes(error.statusCode))) throw error
    }
  }
  return result
}
