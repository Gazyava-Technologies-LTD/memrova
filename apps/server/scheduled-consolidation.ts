import type { FastifyInstance } from 'fastify'

const period = 60_000

export function scheduleConsolidation(
  app: FastifyInstance,
  run: (after?: string) => string | null,
  intervalMs = period,
) {
  let after: string | undefined
  let timer: NodeJS.Timeout | undefined
  let failed = false
  app.addHook('onReady', async () => {
    timer = setInterval(() => {
      try {
        after = run(after) ?? undefined
        failed = false
      } catch {
        if (!failed) console.error('Scheduled memory consolidation could not complete its current page.')
        failed = true
      }
    }, intervalMs)
    timer.unref()
  })
  app.addHook('preClose', async () => clearInterval(timer))
}
