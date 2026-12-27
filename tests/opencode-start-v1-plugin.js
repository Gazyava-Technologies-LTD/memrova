import { readFileSync, realpathSync } from 'node:fs'

export async function StartupFixture({ client, project, directory, worktree }) {
  const cwd = realpathSync(directory)
  const root = realpathSync(worktree)
  return {
    'experimental.chat.system.transform': async ({ sessionID, model }, output) => {
      try {
        const approval = JSON.parse(readFileSync(process.env.MEMROVA_TEST_STARTUP, 'utf8'))
        if (
          approval.enabled !== true ||
          !sessionID ||
          sessionID !== approval.sessionID ||
          project.id !== approval.projectID ||
          cwd !== approval.directory ||
          root !== approval.worktree ||
          model.providerID !== 'fixture' ||
          model.id !== 'fixture' ||
          approval.packet !== '<memrova-context id="fixture">\nSynthetic startup evidence.\n</memrova-context>'
        )
          return
        const { data: session } = await client.session.get({ path: { id: sessionID }, throwOnError: true })
        if (
          session.id !== sessionID ||
          session.projectID !== project.id ||
          realpathSync(session.directory) !== cwd ||
          session.parentID ||
          session.workspaceID
        )
          return
        output.system.push(approval.packet)
      } catch {
        // A missing grant or failed session lookup leaves the model request intact.
      }
    },
  }
}
