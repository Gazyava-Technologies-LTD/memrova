import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

const capabilityNames = [
  'history', 'mcp', 'skills', 'startupHook', 'completionHook', 'plugins',
  'attachments', 'usageMetadata', 'deliveryAcknowledgment',
] as const

type Capability = (typeof capabilityNames)[number]

type Evidence = {
  status: 'verified' | 'limited' | 'unsupported' | 'unverified'
  detail?: string
  reference?: string
}

type Harness = {
  id: string
  name: string
  commands: readonly string[]
  documentation: string
  testedVersion?: string
  evidence?: Partial<Record<Capability, Evidence>>
}

const history = 'docs/harness-checks.md'
const registration = 'docs/registration.md'
const noCollector: Evidence = {
  status: 'unsupported',
  detail: 'Memrova has no built-in collector for this harness’s native history.',
}

const harnesses: readonly Harness[] = [
  {
    id: 'codex', name: 'Codex', commands: ['codex'],
    documentation: 'https://developers.openai.com/codex/config-reference/',
    testedVersion: '0.172.0-alpha.2',
    evidence: {
      history: { status: 'verified', detail: 'Two native CLI JSONL sessions with a local Responses fixture. Other storage formats unverified.', reference: history },
      mcp: { status: 'verified', detail: 'Native registration and local stdio handshake.', reference: registration },
      skills: { status: 'verified', detail: 'Native skill listing in an isolated profile.', reference: registration },
      startupHook: { status: 'verified', detail: 'Trusted SessionStart delivered context to a local Responses fixture. Model behavior unverified.', reference: registration },
    },
  },
  {
    id: 'claude-code', name: 'Claude Code', commands: ['claude'],
    documentation: 'https://code.claude.com/docs/en/hooks',
    testedVersion: '2.1.358',
    evidence: {
      history: { status: 'verified', detail: 'Native CLI JSONL with a local Messages fixture and a separate Agent SDK check.', reference: history },
      mcp: { status: 'verified', detail: 'Native registration and local stdio handshake.', reference: registration },
      skills: { status: 'limited', detail: 'Registration writes the skill. Native discovery is unverified.', reference: registration },
      startupHook: { status: 'verified', detail: 'Native SessionStart delivered a structured handoff to a local Messages fixture. Model behavior unverified.', reference: registration },
    },
  },
  {
    id: 'antigravity', name: 'Antigravity', commands: ['agy', 'antigravity'],
    documentation: 'https://antigravity.google/docs/cli/overview', testedVersion: '1.6.4',
    evidence: {
      history: { ...noCollector, detail: 'The 1.6.4 ACP session methods require authentication. The local transcript format is unverified.', reference: history },
      mcp: { status: 'limited', detail: 'Native configuration listing and standalone stdio probe. Native tool calls are unverified.', reference: registration },
    },
  },
  {
    id: 'cursor', name: 'Cursor', commands: ['cursor', 'cursor-agent', 'agent'],
    documentation: 'https://cursor.com/docs/', evidence: { history: noCollector },
  },
  {
    id: 'opencode', name: 'OpenCode', commands: ['opencode'],
    documentation: 'https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/cli/commands.mdx#session', testedVersion: '2.6.7',
    evidence: {
      history: { status: 'limited', detail: 'Live read-only SQLite collection and JSON export import on 1.19.6 and 2.6.7 for supported local sessions.', reference: 'docs/opencode-live.md' },
      plugins: { status: 'limited', detail: 'Optional model-scoped system context on 1.19.6 and 2.6.7. The history collector works separately.', reference: 'docs/opencode-context.md' },
      mcp: { status: 'verified', detail: 'Native 1.19.6 and 2.6.7 connect to the installed stdio server in isolated profiles. Tool inventory is verified through the Memrova probe.', reference: registration },
    },
  },
  {
    id: 'gemini-cli', name: 'Gemini CLI', commands: ['gemini'],
    documentation: 'https://geminicli.com/docs/cli/session-management/', testedVersion: '0.74.1',
    evidence: {
      history: { status: 'limited', detail: 'Live collection from the selected 0.74.1 runtime directory and one-time session imports.', reference: 'docs/gemini-live.md' },
      startupHook: { status: 'limited', detail: 'Optional SessionStart for 0.74.1 in a trusted workspace. Tested headless startup and resume with a local endpoint.', reference: 'docs/gemini-start-evidence.md' },
      mcp: { status: 'verified', detail: 'Native 0.74.1 connected in a trusted synthetic workspace and left the server disabled in an untrusted workspace.', reference: 'docs/gemini-registration.md' },
    },
  },
  {
    id: 'generic', name: 'Generic', commands: [],
    documentation: 'https://modelcontextprotocol.io/specification/',
    evidence: {
      mcp: { status: 'verified', detail: 'Local stdio with a synthetic client using the official SDK.', reference: 'tests/mcp.test.ts' },
      skills: { status: 'limited', detail: 'Portable skill available. Loading depends on the client.', reference: 'skills/memrova/SKILL.md' },
    },
  },
]

type Installation = {
  status: 'candidate_found' | 'not_detected' | 'inspection_incomplete' | 'not_applicable'
  command?: string
  version: null
}

export type DiscoveryReport = {
  id: string
  name: string
  installation: Installation
  profiles: 'not_checked' | 'not_applicable'
  documentation: string
  testedVersion: string | null
  capabilities: Record<Capability, Evidence>
}

async function findCommand(commands: readonly string[], directories: readonly string[]): Promise<Installation> {
  if (!commands.length) return { status: 'not_applicable', version: null }
  const extensions = process.platform === 'win32' ? ['.exe', '.com', '.cmd', '.bat'] : ['']
  let incomplete = false
  for (const directory of directories) {
    for (const command of commands) {
      for (const extension of extensions) {
        const candidate = join(directory, command + extension)
        try {
          if (!(await stat(candidate)).isFile()) continue
          if (process.platform !== 'win32') await access(candidate, constants.X_OK)
          return { status: 'candidate_found', command, version: null }
        } catch (error) {
          const { code, syscall } = error as NodeJS.ErrnoException
          if (code === 'ENOENT' || code === 'ENOTDIR' || (code === 'EACCES' && syscall === 'access')) continue
          incomplete = true
        }
      }
    }
  }
  return { status: incomplete ? 'inspection_incomplete' : 'not_detected', version: null }
}

export async function discover(): Promise<DiscoveryReport[]> {
  // Absolute PATH entries suffice for hints. There is no shell or file-content probe.
  const absolute = (entry: string) => process.platform === 'win32'
    ? /^[a-z]:[\\/]/i.test(entry)
    : isAbsolute(entry)
  const directories = [...new Set((process.env.PATH ?? '').split(delimiter).filter(absolute))]
  return Promise.all(harnesses.map(async (harness) => ({
    id: harness.id,
    name: harness.name,
    installation: await findCommand(harness.commands, directories),
    profiles: harness.commands.length ? 'not_checked' : 'not_applicable',
    documentation: harness.documentation,
    testedVersion: harness.testedVersion ?? null,
    capabilities: Object.fromEntries(capabilityNames.map((name) => [
      name, { ...(harness.evidence?.[name] ?? { status: 'unverified' }) },
    ])) as Record<Capability, Evidence>,
  })))
}
