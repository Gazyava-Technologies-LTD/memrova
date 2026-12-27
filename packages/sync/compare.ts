import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'

const count = z.int().nonnegative()
const state = z
  .strictObject({
    format: z.literal('memrova-sync-report-v1'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    counts: z.strictObject({
      revisions: count,
      heads: count,
      sources: count,
      conflicts: count,
      deletions: count,
    }),
    unresolved: count,
  })
  .refine(
    (value) => value.unresolved <= value.counts.conflicts && value.counts.heads <= value.counts.revisions,
  )
const server = z.strictObject({ side: z.literal('server'), state, queue: z.null() })
const device = z.strictObject({
  side: z.literal('device'),
  state,
  queue: z.strictObject({ pending: count, rejected: count }),
})
const limit = 4096

// Reports fit on one page. Never follow a final symlink or consume a pipe,
// and never relay parser messages, file paths or hashes to the comparison log.
function read<T extends typeof server | typeof device>(
  schema: T,
  path: string,
  position: number,
  seen: Set<string>,
): z.infer<T> {
  try {
    const before = lstatSync(path, { bigint: true })
    if (!before.isFile() || before.size > limit) throw Error()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = fstatSync(fd, { bigint: true })
      const identity = info.dev + ':' + info.ino
      if (
        !info.isFile() ||
        before.dev !== info.dev ||
        before.ino !== info.ino ||
        before.size !== info.size ||
        seen.has(identity)
      )
        throw Error()
      seen.add(identity)
      const buffer = Buffer.alloc(limit + 1)
      const size = readSync(fd, buffer)
      if (size !== Number(info.size)) throw Error()
      return schema.parse(JSON.parse(buffer.toString('utf8', 0, size))) as z.infer<T>
    } finally {
      closeSync(fd)
    }
  } catch {
    throw new RangeError('Invalid sync report at position ' + position)
  }
}

export function compareFiles(paths: string[]) {
  if (paths.length !== 3 && paths.length !== 6)
    throw new RangeError('Usage: memrova sync-report compare SERVER A B [SERVER2 A2 B2]')
  const seen = new Set<string>()
  const snapshots = []
  for (let offset = 0; offset < paths.length; offset += 3) {
    const remote = read(server, paths[offset], offset + 1, seen)
    const clients = [1, 2].map((n) => read(device, paths[offset + n], offset + n + 1, seen))
    snapshots.push({ remote, clients })
  }
  const rounds = snapshots.map(({ remote, clients }) => {
    const devices = clients.map((client) => ({
      matches_server: isDeepStrictEqual(client.state, remote.state),
      unresolved: client.state.unresolved,
      ...client.queue,
    }))
    return {
      states_match: devices.every((entry) => entry.matches_server),
      unresolved: remote.state.unresolved,
      devices,
    }
  })
  const repeat_unchanged = snapshots.length === 2 ? isDeepStrictEqual(snapshots[0], snapshots[1]) : null
  const clean =
    repeat_unchanged !== false &&
    rounds.every(
      (round) =>
        round.states_match && round.unresolved === 0 && round.devices.every((d) => !d.pending && !d.rejected),
    )
  return { clean, rounds, repeat_unchanged }
}
