import { appendFile, readFile, realpath } from 'node:fs/promises'

const profile = `${process.env.XDG_CONFIG_HOME}/opencode`
const observed = '/work/hook-lookups.jsonl'

export default {
  id: 'memrova-start-v2-fixture',
  async setup(ctx) {
    await ctx.session.hook('context', async (event) => {
      try {
        const session = await ctx.session.get({ sessionID: event.sessionID })
        await appendFile(observed, JSON.stringify({ location: ctx.location, session }) + '\n')
        const grant = JSON.parse(await readFile(`${profile}/fixture-approval.json`, 'utf8'))
        if (
          grant.sessionID !== event.sessionID ||
          event.model.providerID !== 'fixture' || event.model.id !== 'fixture' ||
          ctx.location.workspaceID !== undefined ||
          await realpath(ctx.location.directory) !== grant.root ||
          await realpath(ctx.location.project.directory) !== grant.root ||
          ctx.location.project.id !== session.projectID ||
          session.id !== event.sessionID || session.parentID || session.fork || session.revert ||
          await realpath(session.location.directory) !== grant.root ||
          typeof grant.packet !== 'string'
        ) return
        event.system.push({ type: 'text', text: grant.packet })
      } catch {
        // A missing grant or failed read leaves the ordinary request intact.
      }
    })
  },
}
