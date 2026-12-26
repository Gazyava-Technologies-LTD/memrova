export const workerSchema = `
 CREATE TABLE IF NOT EXISTS jobs(
   id TEXT PRIMARY KEY, stream TEXT NOT NULL, branch TEXT NOT NULL, state TEXT NOT NULL,
   attempts INTEGER NOT NULL DEFAULT 0, indexed INTEGER NOT NULL DEFAULT 0, last_error TEXT
 ) STRICT;
 CREATE TABLE IF NOT EXISTS bindings(
   device TEXT NOT NULL, profile TEXT NOT NULL, root_hash TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
   remote_hash TEXT, PRIMARY KEY(device,profile,root_hash)
 ) STRICT;
`
