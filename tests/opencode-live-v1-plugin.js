import { appendFileSync } from 'node:fs'

export async function Probe({ client, project, directory, worktree }) {
  const record = (data) => appendFileSync(process.env.MEMROVA_TEST_EVENTS, JSON.stringify(data) + '\n')
  record({ hook: 'init', projectID: project.id, directory, worktree })
  return {
    'chat.message': async (input, output) => record({ hook: 'chat.message', directory, input, output }),
    event: async ({ event }) => {
      if (event.type.startsWith('session.') || event.type.startsWith('message.')) {
        record({ hook: 'event', directory, event })
      }
      if (event.type !== 'session.idle') return
      try {
        const path = { id: event.properties.sessionID }
        const { data: info } = await client.session.get({ path, throwOnError: true })
        const { data: messages } = await client.session.messages({ path, throwOnError: true })
        record({ hook: 'snapshot', directory, info, messages })
      } catch (error) {
        record({ hook: 'error', directory, error: String(error) })
      }
    },
  }
}
