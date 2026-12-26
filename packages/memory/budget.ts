import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { atomic } from '../sync/store.js'

const count = z.int().nonnegative().max(1_000_000_000_000)
const label = z.string().regex(/^[A-Za-z0-9._:/-]{1,128}$/)
const policySchema = z.strictObject({
  allowed_streams: z.array(label),
  local_only: z.boolean(),
  provider: z.enum(['agent', 'official-cli', 'ollama', 'api']),
  enabled: z.boolean(),
  model: label,
  max_daily_calls: count,
  max_monthly_calls: count,
  daily_micros: count,
  monthly_micros: count,
  timeout_ms: z.int().min(1).max(300_000),
})
const requestSchema = z.strictObject({
  operation_id: label,
  stream: label,
  upper_micros: count.optional(),
})

type Policy = z.infer<typeof policySchema>
type Request = z.infer<typeof requestSchema>

const schema = `CREATE TABLE IF NOT EXISTS ai_reservations(
  operation_id TEXT PRIMARY KEY, stream TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  reserved_at TEXT NOT NULL, upper_micros INTEGER NOT NULL, held_micros INTEGER NOT NULL,
  limits TEXT NOT NULL, state TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS ai_window ON ai_reservations(reserved_at);`

function reserve(db: DatabaseSync, policy: Policy, request: Request, upper: number) {
  return atomic(db, () => {
    db.exec(schema)
    if (db.prepare('SELECT 1 FROM ai_reservations WHERE operation_id=?').get(request.operation_id)) {
      return 'already_reserved'
    }
    const now = new Date().toISOString()
    const totals = db.prepare(`SELECT count(*) calls, coalesce(sum(held_micros),0) cost
      FROM ai_reservations WHERE reserved_at>=?`)
    // Global counters include every enabled model, including outstanding calls.
    const daily = totals.get(now.slice(0, 10))!
    const monthly = totals.get(now.slice(0, 7))!
    if (
      Number(daily.calls) >= policy.max_daily_calls ||
      Number(monthly.calls) >= policy.max_monthly_calls ||
      Number(daily.cost) + upper > policy.daily_micros ||
      Number(monthly.cost) + upper > policy.monthly_micros
    )
      return 'budget_exhausted'
    const { daily_micros, monthly_micros, max_daily_calls, max_monthly_calls } = policy
    db.prepare(`INSERT INTO ai_reservations VALUES(?,?,?,?,?,?,?,?,'pending')`).run(
      request.operation_id,
      request.stream,
      policy.provider,
      policy.model,
      now,
      upper,
      upper,
      JSON.stringify({ daily_micros, monthly_micros, max_daily_calls, max_monthly_calls }),
    )
    return undefined
  })
}

/**
 * This internal gate accepts owner policy and a pre-approved in-process adapter.
 * The adapter must enforce its quoted cost ceiling and honor cancellation. Never
 * pass this gate a model callback or limits supplied by an untrusted client.
 */
export async function executeBudgeted<T>(
  db: DatabaseSync,
  limits: Policy,
  input: Request,
  adapter?: (signal: AbortSignal) => Promise<{ value: T; actual_micros: number }>,
) {
  const policy = policySchema.parse(limits)
  const request = requestSchema.parse(input)
  if (
    !policy.enabled ||
    !policy.allowed_streams.includes(request.stream) ||
    (policy.local_only && policy.provider !== 'ollama')
  )
    return { state: 'disabled' as const }
  if (!adapter) return { state: 'unavailable' as const }
  if (request.upper_micros === undefined) return { state: 'unknown_price' as const }
  if (db.isTransaction) throw new Error('Commit before requesting a budget reservation')
  const deferred = reserve(db, policy, request, request.upper_micros)
  if (deferred) return { state: deferred }
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const settle = db.prepare('UPDATE ai_reservations SET state=?, held_micros=? WHERE operation_id=?')
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // An abort handler can synchronously resolve the adapter promise.
        reject(new Error('Timeout'))
        controller.abort()
      }, policy.timeout_ms)
    })
    const response = await Promise.race([adapter(controller.signal), timeout])
    const actual = count.parse(response.actual_micros)
    const state = actual > request.upper_micros ? 'cost_overrun' : 'settled'
    settle.run(state, actual, request.operation_id)
    return state === 'settled' ? { state, value: response.value } : { state }
  } catch {
    // A provider may already have charged. Keep the reservation until reconciled.
    settle.run('unknown', request.upper_micros, request.operation_id)
    return { state: 'unknown' as const }
  } finally {
    clearTimeout(timer)
  }
}
