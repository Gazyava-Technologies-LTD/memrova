import type { DatabaseSync } from 'node:sqlite'

export const messageSchema = `
CREATE TABLE IF NOT EXISTS messages(
  stream TEXT NOT NULL DEFAULT 'global', id TEXT NOT NULL, conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL, redacted_text TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload)),
  PRIMARY KEY(stream,id)
) STRICT;
CREATE INDEX IF NOT EXISTS message_order ON messages(stream,conversation_id,seq,id);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(redacted_text, tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS msg_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid,redacted_text) VALUES(new.rowid,new.redacted_text);
END;
CREATE TRIGGER IF NOT EXISTS msg_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid=old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS msg_update AFTER UPDATE OF redacted_text ON messages BEGIN
  UPDATE messages_fts SET redacted_text=new.redacted_text WHERE rowid=old.rowid;
END;`

export function searchMessages(
  db: DatabaseSync,
  query: string,
  limit = 20,
  stream = 'global',
  branch?: string,
) {
  if (!query.trim() || query.length > 1024 || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new RangeError('Invalid search')
  return db
    .prepare(
      `SELECT m.* FROM messages_fts f JOIN messages m ON m.rowid=f.rowid
    WHERE messages_fts MATCH ? AND m.stream=?
    AND (? IS NULL OR nullif(m.payload->>'branch','') IS NULL OR m.payload->>'branch'=?)
    ORDER BY rank,m.id LIMIT ?`,
    )
    .all('"' + query.replaceAll('"', '""') + '"', stream, branch ?? null, branch ?? null, limit)
}
