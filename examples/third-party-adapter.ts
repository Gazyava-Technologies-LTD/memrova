import { createHash } from 'node:crypto'
import { Client, type HistoryMessage, type Operation, type Receipt } from 'memrova/sdk'

interface Transcript {
  profile: string
  id: string
  branch: string
  messages: {
    id: string
    role: 'user' | 'assistant'
    occurredAt: string
    redactedText: string
  }[]
}

type Put = Extract<Operation, { type: 'message.put' }>
const source = 'example-adapter'
const identifier = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// The caller supplies approved, already redacted text from its own export.
export async function importTranscript(client: Client, stream: string, transcript: Transcript) {
  const conversation = identifier(source, transcript.profile, transcript.id)
  const operations: Put[] = transcript.messages.map((row, seq) => {
    const id = identifier(conversation, row.id)
    const payload: HistoryMessage = {
      id,
      conversation_id: conversation,
      source,
      profile: transcript.profile,
      native_id: identifier(transcript.id),
      native_key: identifier(row.id),
      seq,
      role: row.role,
      kind: 'text',
      occurred_at: row.occurredAt,
      redacted_text: row.redactedText,
      origin_type: 'export',
      branch: transcript.branch,
    }
    return {
      type: 'message.put',
      entity_id: id,
      // A repeated import has the same ID. A changed row requires an explicit revision workflow.
      op_id: identifier(source, 'message.put', id),
      base_rev: null,
      payload,
    }
  })
  // Check capabilities and fetch the current deletion barrier before writing.
  const capabilities = await client.capabilities()
  if (!capabilities.features.includes('sync')) throw new Error('Server sync unavailable')
  const { epoch, barrier } = await client.pull({ stream })
  const receipts: Receipt[] = []
  // Small batches fit the HTTP byte limit for any valid message, including escaped JSON text.
  for (let offset = 0; offset < operations.length; offset += 2) {
    const result = await client.push({
      stream,
      epoch,
      barrier,
      operations: operations.slice(offset, offset + 2),
    })
    receipts.push(...result.results)
  }
  return { conversation, receipts }
}

export const exampleTranscript: Transcript = {
  profile: 'demo',
  id: 'release-notes',
  branch: 'main',
  messages: [
    {
      id: 'first',
      role: 'user',
      occurredAt: '2026-01-01T10:00:00.000Z',
      redactedText: 'Use JSONL for the release notes export.',
    },
    {
      id: 'second',
      role: 'assistant',
      occurredAt: '2026-01-01T10:00:01.000Z',
      redactedText: 'Check the empty release notes export.',
    },
  ],
}

if (import.meta.main) {
  const { MEMROVA_URL, MEMROVA_DEVICE_TOKEN, MEMROVA_STREAM } = process.env
  if (!MEMROVA_URL || !MEMROVA_DEVICE_TOKEN || !MEMROVA_STREAM) {
    throw new Error('Set MEMROVA_URL, MEMROVA_DEVICE_TOKEN and MEMROVA_STREAM for a test server')
  }
  const { conversation, receipts } = await importTranscript(
    new Client(MEMROVA_URL, MEMROVA_DEVICE_TOKEN),
    MEMROVA_STREAM,
    exampleTranscript,
  )
  const outcomes = receipts.map(({ outcome }) => outcome)
  console.log(JSON.stringify({ conversation, outcomes }))
  if (outcomes.some((outcome) => outcome !== 'applied' && outcome !== 'duplicate')) process.exitCode = 1
}
