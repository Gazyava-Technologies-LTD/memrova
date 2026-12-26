import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { executeBudgeted } from '../packages/memory/index.js'

const policy = {
  allowed_streams: ['global'],
  local_only: false,
  provider: 'api' as const,
  enabled: true,
  model: 'synthetic-v1',
  max_daily_calls: 10,
  max_monthly_calls: 20,
  daily_micros: 10,
  monthly_micros: 20,
  timeout_ms: 2000,
}
const request = { operation_id: 'first', stream: 'global', upper_micros: 7 }

test('T15: outstanding calls reserve the upper bound and reconcile actual usage', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    let calls = 0
    const provider = async () => {
      calls++
      return { value: 'answer', actual_micros: 3 }
    }
    const [one, two] = await Promise.all([
      executeBudgeted(db, policy, request, provider),
      executeBudgeted(db, policy, { ...request, operation_id: 'second' }, provider),
    ])
    expect(one).toEqual({ state: 'settled', value: 'answer' })
    expect(two.state).toBe('budget_exhausted')
    expect(calls).toBe(1)
    expect((await executeBudgeted(db, policy, request, provider)).state).toBe('already_reserved')
    expect((await executeBudgeted(db, policy, { ...request, operation_id: 'second' }, provider)).state).toBe(
      'settled',
    )
    expect(calls).toBe(2)
  } finally {
    db.close()
  }
})

test('T15: no dispatch without scope, provider, pricing or permission, no replay after timeout', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    let calls = 0
    const provider = async (signal: AbortSignal) => {
      calls++
      return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error())))
    }
    expect((await executeBudgeted(db, policy, request)).state).toBe('unavailable')
    expect((await executeBudgeted(db, policy, { ...request, upper_micros: undefined }, provider)).state).toBe(
      'unknown_price',
    )
    expect((await executeBudgeted(db, policy, { ...request, stream: 'project:other' }, provider)).state).toBe(
      'disabled',
    )
    expect((await executeBudgeted(db, { ...policy, local_only: true }, request, provider)).state).toBe(
      'disabled',
    )
    expect(calls).toBe(0)
    expect((await executeBudgeted(db, { ...policy, timeout_ms: 10 }, request, provider)).state).toBe(
      'unknown',
    )
    expect((await executeBudgeted(db, policy, request, provider)).state).toBe('already_reserved')
    expect((await executeBudgeted(db, policy, { ...request, operation_id: 'second' }, provider)).state).toBe(
      'budget_exhausted',
    )
    expect(calls).toBe(1)
    expect(db.prepare('SELECT held_micros FROM ai_reservations').get()?.held_micros).toBe(7)
  } finally {
    db.close()
  }
})
