import type { DatabaseSync } from 'node:sqlite'

export const attachmentEntryLimit = 256 * 1024
export const attachmentStreamLimit = 4 * 1024 * 1024
export const attachmentEntryCountLimit = 256

const table = `CREATE TABLE attachments(
  stream TEXT NOT NULL CHECK(stream GLOB 'project:*'),
  id TEXT NOT NULL CHECK(length(id)=64 AND id NOT GLOB '*[^a-f0-9]*'),
  message_id TEXT NOT NULL CHECK(length(message_id)=64 AND message_id NOT GLOB '*[^a-f0-9]*'),
  revision INTEGER NOT NULL CHECK(revision>0),
  branch TEXT NOT NULL CHECK(length(branch) BETWEEN 1 AND 256),
  mime TEXT NOT NULL CHECK(mime='text/plain'),
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND ${attachmentEntryLimit}),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  content BLOB NOT NULL CHECK(length(content)=bytes),
  PRIMARY KEY(stream,id),
  UNIQUE(stream,message_id,revision,sha256),
  FOREIGN KEY(stream,message_id) REFERENCES messages(stream,id) ON DELETE CASCADE,
  FOREIGN KEY(stream,message_id,revision) REFERENCES sync_revisions(stream,entity_id,revision) ON DELETE CASCADE
) STRICT`

const immutable = `CREATE TRIGGER attachments_immutable BEFORE UPDATE ON attachments BEGIN
  SELECT RAISE(ABORT,'Attachment records are immutable');
END`

export const attachmentSchema = table + ';\n' + immutable + ';'

export function isAttachmentDatabase(db: DatabaseSync) {
  const definition = db.prepare('SELECT sql FROM sqlite_schema WHERE name=? AND type=?')
  const matches = (name: string, type: string, expected: string) => {
    const row = definition.get(name, type)
    return (
      typeof row?.sql === 'string' && row.sql.replace(/\s+/gu, ' ').trim() === expected.replace(/\s+/gu, ' ')
    )
  }
  return matches('attachments', 'table', table) && matches('attachments_immutable', 'trigger', immutable)
}
