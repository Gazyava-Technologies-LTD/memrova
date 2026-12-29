export type SecurityEvent = 'login' | 'pairing'
export type OperationalHealth = {
  conflicts: number | null
  storageLow: boolean | null
}

const groupMs = 10_000
const minRetryMs = 30_000
const maxRetryMs = 300_000

export function securityNotifications(send: (text: string) => Promise<unknown>) {
  let pending = { login: 0, pairing: 0 }
  let health: OperationalHealth | undefined
  let pendingHealth: { conflicts?: string; storage?: string } = {}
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
    const { conflicts, storage } = pendingHealth
    pending = { login: 0, pairing: 0 }
    pendingHealth = {}
    const lines = [
      interrupted
        ? 'Memrova security notifications resumed. Some earlier alerts may be missing.'
        : conflicts || storage
          ? 'Memrova activity.'
          : 'Memrova security activity.',
    ]
    if (login) lines.push('Successful owner sign-ins: ' + login)
    if (pairing) lines.push('New device pairings: ' + pairing)
    if (conflicts) lines.push(conflicts)
    if (storage) lines.push(storage)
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
      } else if (pending.login || pending.pairing || pendingHealth.conflicts || pendingHealth.storage) {
        schedule(groupMs)
      }
    }
  }

  return {
    notify(event: SecurityEvent, count = 1) {
      if (stopped) return
      pending[event] += count
      schedule(groupMs)
    },
    observe(next: OperationalHealth) {
      if (stopped) return
      if (next.conflicts !== health?.conflicts && (health || next.conflicts !== 0)) {
        pendingHealth.conflicts =
          next.conflicts === null
            ? 'Unresolved conflict count unavailable.'
            : next.conflicts === 0 && health?.conflicts
              ? 'Unresolved conflicts cleared: 0'
              : 'Unresolved conflicts: ' + next.conflicts
      }
      if (next.storageLow !== health?.storageLow && (health || next.storageLow !== false)) {
        pendingHealth.storage =
          next.storageLow === null
            ? 'Storage reserve check unavailable.'
            : next.storageLow
              ? 'Storage below the server write reserve.'
              : health?.storageLow === true
                ? 'Storage write reserve restored.'
                : 'Storage reserve check available. Free space meets the reserve.'
      }
      health = next
      if (pendingHealth.conflicts || pendingHealth.storage) schedule(groupMs)
    },
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
