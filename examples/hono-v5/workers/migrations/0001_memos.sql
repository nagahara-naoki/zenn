CREATE TABLE memos (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (owner_id, title)
);

CREATE INDEX memos_by_owner_time
  ON memos (owner_id, created_at DESC, id DESC);
