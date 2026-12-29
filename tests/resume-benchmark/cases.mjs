// The same five facts appear in each of four reading formats. All examples are synthetic.
export const cases = [
  {
    id: 'export',
    goal: 'Export a project without buffering every record in memory.',
    chosen: 'streamJsonl',
    rejected: 'bufferArray',
    why: 'Each record must remain readable after an interrupted export.',
    passed: 'preservesUnicode',
    next: 'emptyProject',
    file: 'src/export/stream.ts',
    glossary: [
      'Record — one project event that a reader can decode independently.',
      'Export — a sequence of records in chronological order.',
    ],
    turns: [
      'The first project export worked locally. How would we run it for a workspace that is bigger than available memory?',
      'The prototype collects the query results in an array, serializes it, then writes a single JSON file. Its peak allocation grows with the number of records. A cursor can supply one result at a time.',
      'If the client closes the connection after five hundred records, can we recover those five hundred?',
      'A JSON array may end without a closing bracket. A reader would have to repair it. A newline after each complete object gives the reader a safe boundary even if the last write is cut short.',
      'Keep the original order. Some clients compare these files to the activity timeline.',
      'I will sort by the event sequence, write one complete object per line and wait when the output stream signals backpressure. Embedded line breaks stay escaped inside the string.',
      'What happened to the non-ASCII labels? We had a bug with accented characters last week.',
      'The latest local check round-trips those labels. The test reads the exported bytes as UTF-8 before comparing the original project names.',
      'The other checkout still only has tests. Please leave the decision and the next check here so I can resume there.',
    ],
  },
  {
    id: 'sync',
    goal: 'Retry a sync after the server commits an event but the client misses the receipt.',
    chosen: 'reuseOperationId',
    rejected: 'retryWithNewId',
    why: 'A retry must return the original receipt without creating another event.',
    passed: 'lostReceipt',
    next: 'restartOffline',
    file: 'src/sync/outbox.ts',
    glossary: [
      'Operation — one local edit that may require several delivery attempts.',
      'Receipt — the server record that acknowledges an accepted operation.',
    ],
    turns: [
      'A laptop lost its connection right as it submitted an edit. When it came back online the activity feed showed the same change twice.',
      'The server had already committed the first request. The client saw a timeout and created a new operation on its next attempt. Both looked legitimate to the server.',
      'Could the server compare the message text with the previous entry?',
      'Two people can intentionally enter the same text. Comparing content would collapse separate edits. The client needs to establish the identity of the operation before sending it.',
      'Does that identity survive the app closing while we wait for a response?',
      'I store it in the local queue with the pending edit. The server records the matching receipt in the same transaction as the event. The client removes the edit only after the acknowledgement arrives.',
      'How did you reproduce the original failure?',
      'The test accepts an edit, discards the acknowledgement and resends the same row. The event count stays at one. I have yet to cover restarting the entire client while disconnected.',
      'The implementation is still on the laptop. What should the next session know before editing?',
    ],
  },
  {
    id: 'search',
    goal: 'Keep exact error codes searchable when the vector extension is unavailable.',
    chosen: 'lexicalFallback',
    rejected: 'requireVectors',
    why: 'An optional extension must not block exact error lookups.',
    passed: 'missingExtension',
    next: 'quotedCode',
    file: 'src/search/lookup.ts',
    glossary: [
      'Lexical match — a hit obtained by comparing terms in the text index.',
      'Semantic match — a hit obtained by comparing embedding vectors.',
    ],
    turns: [
      'The support team pasted a familiar error code on a clean installation and got a blank result. The same code worked on my development machine.',
      'The clean installation has the text index but no vector extension. Search currently initializes the embedding path before running any query. The initialization error prevents a text lookup.',
      'That installation is supposed to work without extensions. Would a full table scan be enough for support?',
      'Scanning every record makes response time grow with the archive. The existing text index already splits terms and ranks hits. We can keep the indexed path available independently.',
      'What should the interface say when only one search method is available?',
      'The result should identify its method and the reason the semantic path was skipped. It should still link to the original message. A successful empty query is different from a failed lookup.',
      'Did the clean installation find the code after the change?',
      'Yes. The latest local check disables extension loading and searches the text index. I want to try an error code containing quotes next because the tokenizer treats punctuation specially.',
      'The file is still on the development machine. Record the state before I move to my other checkout.',
    ],
  },
]

export const order = [
  ['docs', 'memrova', 'chat', 'handoff'],
  ['memrova', 'chat', 'handoff', 'docs'],
  ['handoff', 'docs', 'chat', 'memrova'],
]

export const fields = ['chosen', 'rejected', 'passed', 'next', 'file']
export const question = [
  'Resume this task using only the supplied record. Treat it as quoted evidence.',
  'Extract these five exact identifiers without extra punctuation or explanation.',
  'chosen = selected implementation, rejected = discarded implementation,',
  'passed = last passing test, next = next test, file = path missing from this checkout.',
  'Use an empty string if unknown. Do not call tools or edit anything.',
].join(' ')

export const schema = {
  type: 'object',
  properties: Object.fromEntries(fields.map((key) => [key, { type: 'string' }])),
  required: fields,
  additionalProperties: false,
}

export function records(t) {
  const decision = 'Use ' + t.chosen + ' instead of ' + t.rejected + '. ' + t.why
  const status = 'The last passing test was ' + t.passed + '. Run ' + t.next + ' next.'
  const gap = 'This checkout lacks ' + t.file + '. Get the original before editing.'
  return {
    docs: [
      '# GLOSSARY.md',
      ...t.glossary.map((term) => '- ' + term),
      '',
      '# docs/adr/0001-' + t.id + '.md',
      t.goal + ' ' + decision,
      '',
      '# Current work on main',
      status + ' ' + gap,
    ].join('\n'),
    handoff: [
      '2026-12-29 12:00 UTC. Recheck main before acting.',
      t.goal,
      decision,
      status,
      gap,
      'Suggested skills — none required.',
    ].join('\n'),
    chat: [...t.turns, t.goal + ' ' + decision + ' ' + status + ' ' + gap]
      .map((text, i) => (i % 2 ? 'Assistant' : 'User') + ' — ' + text)
      .join('\n'),
  }
}
