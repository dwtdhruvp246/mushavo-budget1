CREATE TABLE IF NOT EXISTS exchange_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_slot INTEGER NOT NULL DEFAULT -1,
  checked_at TEXT,
  outcome TEXT,
  as_of TEXT,
  snapshot TEXT
);
INSERT OR IGNORE INTO exchange_cache (id) VALUES (1);
