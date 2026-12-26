// The same materialized revision history is used in each server DB and device cache.
// Deletions use a separate ordering index so a lagging reader always sees them first.
export const syncSchema = `
CREATE TABLE IF NOT EXISTS sync_streams(
  stream TEXT PRIMARY KEY, epoch TEXT NOT NULL, cursor_key BLOB NOT NULL,
  sequence INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS sync_revisions(
  stream TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('message','memory','handoff')), payload TEXT NOT NULL,
  author TEXT NOT NULL, created_at TEXT NOT NULL, parent_rev INTEGER, base_rev INTEGER,
  server_seq INTEGER NOT NULL, conflict_id TEXT, resolved_id TEXT,
  PRIMARY KEY(stream,entity_id,revision), UNIQUE(stream,server_seq)
) STRICT;
CREATE TABLE IF NOT EXISTS sync_heads(
  stream TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
  conflicted INTEGER NOT NULL CHECK(conflicted IN (0,1)),
  PRIMARY KEY(stream,entity_id),
  FOREIGN KEY(stream,entity_id,revision) REFERENCES sync_revisions(stream,entity_id,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS sync_conflicts(
  stream TEXT NOT NULL, conflict_id TEXT NOT NULL, entity_id TEXT NOT NULL,
  current_rev INTEGER NOT NULL, variant_rev INTEGER NOT NULL, resolved_rev INTEGER,
  PRIMARY KEY(stream,conflict_id)
) STRICT;
CREATE INDEX IF NOT EXISTS sync_open ON sync_conflicts(stream,entity_id,resolved_rev);
CREATE TABLE IF NOT EXISTS sync_sources(
  stream TEXT NOT NULL, source_id TEXT NOT NULL, entity_id TEXT NOT NULL,
  PRIMARY KEY(stream,source_id,entity_id)
) STRICT;
CREATE INDEX IF NOT EXISTS sync_references ON sync_sources(stream,entity_id);
CREATE TABLE IF NOT EXISTS sync_receipts(
  stream TEXT NOT NULL, op_id TEXT NOT NULL, author TEXT NOT NULL,
  digest TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(stream,op_id)
) STRICT;
CREATE TABLE IF NOT EXISTS sync_tombstones(
  stream TEXT NOT NULL, entity_id TEXT NOT NULL, server_seq INTEGER NOT NULL,
  deleted_at TEXT NOT NULL, PRIMARY KEY(stream,entity_id), UNIQUE(stream,server_seq)
) STRICT;
`

export const cacheSchema = `
CREATE TABLE IF NOT EXISTS outbox(
  stream TEXT NOT NULL, op_id TEXT NOT NULL, entity_id TEXT NOT NULL,
  operation TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT,
  PRIMARY KEY(stream,op_id)
) STRICT;
CREATE INDEX IF NOT EXISTS pending_ops ON outbox(stream,state);
CREATE INDEX IF NOT EXISTS pending_entities ON outbox(stream,entity_id);
CREATE TABLE IF NOT EXISTS sync_cursors(
  stream TEXT PRIMARY KEY, epoch TEXT NOT NULL, cursor TEXT NOT NULL,
  barrier TEXT NOT NULL, synced_at TEXT NOT NULL
) STRICT;
`
