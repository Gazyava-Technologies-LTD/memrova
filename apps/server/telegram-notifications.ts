export type SecurityEvent = 'login' | 'pairing'

const groupMs = 10_000
const minRetryMs = 30_000
const maxRetryMs = 300_000

export function securityNotifications(send: (text: string) => Promise<unknown>) {
  let pending = { login: 0, pairing: 0 }
  let timer: NodeJS.Timeout | undefined
  let sending = false
  let stopped = false
  let interrupted = false
  let retryMs = minRetryMs

  function schedule(delay: number) {
    if (stopped || timer || sending) return
    timer = setTimeout(() => {
      timer = undefined
      void deliver()
    }, delay)
    timer.unref()
  }

  async function deliver() {
    sending = true
    const { login, pairing } = pending
    pending = { login: 0, pairing: 0 }
    const lines = [
      interrupted
        ? 'Memrova security notifications resumed. Some earlier alerts may be missing.'
        : 'Memrova security activity.',
    ]
    if (login) lines.push('Successful owner sign-ins: ' + login)
    if (pairing) lines.push('New device pairings: ' + pairing)
    try {
      await send(lines.join('\n'))
      interrupted = false
      retryMs = minRetryMs
    } catch {
      // A transport failure may happen after delivery. Do not replay the attempted batch.
      interrupted = true
    } finally {
      sending = false
      if (interrupted) {
        schedule(retryMs)
        retryMs = Math.min(retryMs * 2, maxRetryMs)
      } else if (pending.login || pending.pairing) schedule(groupMs)
    }
  }

  return {
    notify(event: SecurityEvent) {
      if (stopped) return
      pending[event]++
      schedule(groupMs)
    },
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
