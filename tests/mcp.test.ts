import { expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, writeFileSync, rmSync, realpathSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { cache, collect } from '../apps/daemon/cache.js'
import { serve, invoke } from '../apps/daemon/ipc.js'

it.skipIf(process.platform === 'win32')(
  'uses the official SDK across independent stdio sessions with no credentials or remote calls',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mem-')))
    const home = join(root, 'local')
    const cli = resolve('dist/apps/cli/index.js')
    const path = join(root, 'test.jsonl')
    writeFileSync(
      path,
      JSON.stringify({
        type: 'user',
        sessionId: 'session',
        uuid: 'one',
        cwd: root,
        gitBranch: 'feat',
        timestamp: new Date().toISOString(),
        message: { content: 'Экспорт JSONL' },
      }) + '\n',
    )
    const args = {
      source: 'claude-code',
      profile: 'work',
      project: 'export',
      path,
      root,
      consent: true,
      local: true,
    }
    await collect(home, args)
    const db = cache(home, true)
    const server = await serve(home, db, { root, stream: 'project:export', local: true, branch: 'feat' })
    const session = async () => {
      const client = new Client({ name: 'synthetic', version: '1' })
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [cli, 'mcp', '--home', home],
          cwd: root,
        }),
      )
      return client
    }
    try {
      const first = await session()
      try {
        expect((await first.listTools()).tools).toHaveLength(11)
        const result = await first.callTool({ name: 'search_chats', arguments: { query: 'JSONL' } })
        expect(result.isError).toBeFalsy()
        const { id } = JSON.parse((result.content as { text: string }[])[0].text).result[0]
        const memory = await first.callTool({
          name: 'memory_remember',
          arguments: {
            entity_id: 'decision',
            op_id: 'op1',
            payload: {
              kind: 'decision',
              status: 'unverified',
              body: 'JSONL format',
              evidence: [{ message_id: id }],
            },
          },
        })
        expect(JSON.stringify(memory)).toContain('applied')
        const handoff = await first.callTool({
          name: 'handoff_save',
          arguments: {
            entity_id: 'task',
            op_id: 'op2',
            base_rev: null,
            payload: {
              task_id: 'export',
              goal: 'Export',
              branch: 'feat',
              done: ['JSONL'],
              pending: [],
              failed_attempts: [],
              checks: [],
              dirty_paths: ['missing.ts'],
              next: 'Test empty project',
              sources: [id],
            },
          },
        })
        expect(JSON.stringify(handoff)).toContain('applied')
      } finally {
        await first.close()
      }
      const second = await session()
      try {
        expect(
          JSON.stringify(await second.callTool({ name: 'memory_search', arguments: { query: 'format' } })),
        ).toContain('JSONL format')
        expect(JSON.stringify(await second.callTool({ name: 'context_get', arguments: {} }))).toContain(
          'missing.ts',
        )
        expect(
          (await second.callTool({ name: 'query_chats', arguments: { sql: 'not a filter' } })).isError,
        ).toBe(true)
      } finally {
        await second.close()
      }
      const other = join(root, 'other')
      mkdirSync(other)
      await expect(invoke(home, other, 'context_get', {})).rejects.toThrow()
      const hook = async (cwd: string) =>
        new Promise<string>((ok, fail) => {
          const p = execFile(
            process.execPath,
            [cli, 'hook', '--home', home, '--root', root],
            { cwd: root },
            (e, out) => (e ? fail(e) : ok(out)),
          )
          p.stdin!.end(JSON.stringify({ cwd, hook_event_name: 'SessionStart' }))
        })
      expect(JSON.parse(await hook(root)).hookSpecificOutput.additionalContext).toContain(
        'Test empty project',
      )
      expect(JSON.parse(await hook(other))).toEqual({})
    } finally {
      server.close()
      await once(server, 'close')
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  },
  20000,
)
