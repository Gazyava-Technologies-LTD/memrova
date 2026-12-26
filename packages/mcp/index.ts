import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { invoke } from '../../apps/daemon/ipc.js'
import { version } from '../core/protocol.js'
import { tools, descriptions, type Tool } from './tools.js'

export async function mcp(home: string, root: string) {
  const server = new McpServer({ name: 'memrova', version })
  for (const name of Object.keys(tools) as Tool[]) {
    server.registerTool(
      name,
      { description: descriptions[name], inputSchema: tools[name] },
      async (input: unknown) => {
        try {
          const response = await invoke(home, root, name, input)
          return { content: [{ type: 'text' as const, text: JSON.stringify(response) }] }
        } catch {
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: 'Local request failed. Check project, branch, permissions and daemon.',
              },
            ],
          }
        }
      },
    )
  }
  await server.connect(new StdioServerTransport())
  return server
}
