import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { evidenceIds, type Memory } from '../memory/schema.js'
import { eventSchema } from '../sync/protocol.js'
import { parseRow } from '../sync/store.js'
import { freshDirectory, separate } from './files.js'
import { acquireWriter } from './lock.js'
import { measure, projectList, streamName, withDatabase } from './storage.js'

const sections = {
  decision: ['decisions.md', 'Decisions'],
  preference: ['preferences.md', 'Preferences'],
  architecture: ['architecture.md', 'Architecture'],
  task: ['tasks.md', 'Tasks'],
} as const
const statuses: Record<Memory['status'], string> = {
  verified: 'Verified at its recorded snapshot',
  user_stated: 'User stated',
  observed: 'Observed',
  inferred: 'Inferred',
  unverified: 'Unverified',
  outdated: 'Outdated',
  conflicted: 'Conflicted',
}

// Four spaces inside a blockquote keep every line inside a literal code block.
function quote(text: string) {
  return text
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
      (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
    )
    .split(/\r\n|\r|\n/)
    .map((line) => '>     ' + line)
    .join('\n')
}

function writeSection(
  db: DatabaseSync,
  stream: string,
  directory: string,
  kind: keyof typeof sections,
  now: string,
) {
  const [filename, title] = sections[kind]
  const current = db.prepare(`SELECT r.* FROM sync_heads h
    JOIN sync_revisions r USING(stream,entity_id,revision)
    WHERE r.stream=? AND r.kind='memory' AND h.conflicted=0
      AND r.payload->>'kind'=?
      AND r.payload->>'device' IS NULL AND r.payload->>'worktree' IS NULL
      AND r.payload->>'status' NOT IN ('outdated','conflicted')
      AND r.payload->>'lifecycle' IS NOT 'done'
      AND (r.payload->>'expires_at' IS NULL OR julianday(r.payload->>'expires_at') > julianday(?))
      AND NOT EXISTS (SELECT 1 FROM sync_tombstones t WHERE t.stream=r.stream AND t.entity_id=r.entity_id)
    ORDER BY r.entity_id`)
  const source = db.prepare(`SELECT r.server_seq, r.payload->>'branch' AS branch,
      r.payload->>'conversation_id' AS conversation_id
    FROM sync_heads h JOIN sync_revisions r USING(stream,entity_id,revision)
    WHERE r.stream=? AND r.entity_id=? AND r.kind='message' AND h.conflicted=0
      AND NOT EXISTS (SELECT 1 FROM sync_tombstones t WHERE t.stream=r.stream AND t.entity_id=r.entity_id)`)
  const fd = openSync(join(directory, filename), 'wx', 0o600)
  let count = 0
  try {
    writeFileSync(
      fd,
      '# ' +
        title +
        '\n\nHistorical statements are quoted as literal text. Check their status and sources.\n',
    )
    for (const raw of current.iterate(stream, kind, now)) {
      const entry = eventSchema.parse(parseRow(raw))
      if (entry.kind !== 'memory') throw new Error('Invalid memory projection')
      const { payload } = entry
      const ids = evidenceIds(payload)
      const branches = new Set(payload.branch ? [payload.branch] : [])
      const valid = ids.every((id) => {
        const evidence = source.get(stream, id)
        if (!evidence || Number(evidence.server_seq) >= entry.server_seq) return false
        if (typeof evidence.branch === 'string') branches.add(evidence.branch)
        return payload.evidence.every(
          (ref) =>
            ref.message_id !== id || !ref.conversation_id || ref.conversation_id === evidence.conversation_id,
        )
      })
      if (!valid || branches.size > 1) continue
      const [branch] = branches
      writeFileSync(
        fd,
        [
          '',
          '## `' + entry.entity_id + '`',
          '',
          '- Revision: ' + entry.revision,
          '- Status: ' + statuses[payload.status],
          ...(payload.lifecycle ? ['- Lifecycle: ' + payload.lifecycle] : []),
          '- Source message IDs: ' + ids.map((id) => '`' + id + '`').join(', '),
          '',
          ...(branch ? ['Branch', '', quote(branch), ''] : []),
          quote(payload.body),
          '',
        ].join('\n'),
      )
      count++
    }
    fsyncSync(fd)
    return count
  } finally {
    closeSync(fd)
  }
}

export function exportMarkdown(home: string, target: string) {
  separate(home, target)
  const release = acquireWriter(home)
  try {
    const projects = projectList(home)
    const now = new Date().toISOString()
    return freshDirectory(target, () => {
      mkdirSync(join(target, 'projects'), { mode: 0o700 })
      const streams = [null, ...projects].map((project) =>
        withDatabase(home, project, (db) => {
          measure(db, project)
          const stream = streamName(project)
          const directory = project === null ? join(target, 'global') : join(target, 'projects', project)
          mkdirSync(directory, { mode: 0o700 })
          const sectionsWritten = (Object.keys(sections) as (keyof typeof sections)[]).map((kind) => ({
            kind,
            records: writeSection(db, stream, directory, kind, now),
          }))
          return { stream, sections: sectionsWritten }
        }),
      )
      return { format: 'markdown', streams }
    })
  } finally {
    release()
  }
}
