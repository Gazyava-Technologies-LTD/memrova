import { atomic } from '../database/atomic.js'

// Keyed materialization of active memory only. Explicit row IDs survive VACUUM.
// Contentless FTS stores tokens but no second copy of the memory body.
export const memoryTables = `
CREATE INDEX IF NOT EXISTS sync_recent_kind ON sync_revisions(stream,kind,server_seq DESC);
CREATE TABLE IF NOT EXISTS memory_index(
  key INTEGER PRIMARY KEY, stream TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
  UNIQUE(stream,entity_id),
  FOREIGN KEY(stream,entity_id,revision) REFERENCES sync_revisions(stream,entity_id,revision) ON DELETE CASCADE
) STRICT;
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(body,content='',contentless_delete=1);
CREATE TABLE IF NOT EXISTS memory_vectors(
  key INTEGER NOT NULL REFERENCES memory_index(key) ON DELETE CASCADE, model TEXT NOT NULL,
  dimension INTEGER NOT NULL, input_hash TEXT NOT NULL, vector BLOB NOT NULL,
  PRIMARY KEY(key,model)
) STRICT;
CREATE TRIGGER IF NOT EXISTS memory_index_insert AFTER INSERT ON memory_index BEGIN
  INSERT INTO memory_fts(rowid,body)
  SELECT new.key,json_extract(payload,'$.body') FROM sync_revisions
  WHERE stream=new.stream AND entity_id=new.entity_id AND revision=new.revision;
END;
CREATE TRIGGER IF NOT EXISTS memory_index_delete AFTER DELETE ON memory_index BEGIN
  DELETE FROM memory_fts WHERE rowid=old.key;
END;
CREATE TRIGGER IF NOT EXISTS memory_index_head_insert AFTER INSERT ON sync_heads WHEN new.conflicted=0 BEGIN
  INSERT INTO memory_index(stream,entity_id,revision)
  SELECT stream,entity_id,revision FROM sync_revisions
  WHERE stream=new.stream AND entity_id=new.entity_id AND revision=new.revision AND kind='memory';
END;
CREATE TRIGGER IF NOT EXISTS memory_index_head_update AFTER UPDATE ON sync_heads BEGIN
  DELETE FROM memory_index WHERE stream=old.stream AND entity_id=old.entity_id;
  INSERT INTO memory_index(stream,entity_id,revision)
  SELECT stream,entity_id,revision FROM sync_revisions
  WHERE new.conflicted=0 AND stream=new.stream AND entity_id=new.entity_id AND revision=new.revision AND kind='memory';
END;
CREATE TRIGGER IF NOT EXISTS memory_index_head_delete AFTER DELETE ON sync_heads BEGIN
  DELETE FROM memory_index WHERE stream=old.stream AND entity_id=old.entity_id;
END;
INSERT OR IGNORE INTO memory_index(stream,entity_id,revision)
  SELECT stream,entity_id,revision FROM sync_heads JOIN sync_revisions USING(stream,entity_id,revision)
  WHERE conflicted=0 AND kind='memory';
CREATE TABLE IF NOT EXISTS context_log(
  context_id TEXT PRIMARY KEY, stream TEXT NOT NULL, prepared_at TEXT NOT NULL, sent_at TEXT,
  acknowledged_at TEXT, metadata TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS context_fingerprints(
  stream TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(stream,digest)
) STRICT;
`

export function ensureMemoryTables(db: import('node:sqlite').DatabaseSync) {
  // An interrupted older setup could leave only the first tables. Check the
  // end of the sequence too, and commit all DDL and the backfill together.
  const ready = db
    .prepare(
      "SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('memory_index','context_fingerprints')",
    )
    .get()
  if (ready?.n !== 2) atomic(db, () => db.exec(memoryTables))
}
