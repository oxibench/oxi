-- Applied by server/deploy.sh; safe to run again.
-- Daily totals only: no visitor, address or session is ever stored.
CREATE TABLE IF NOT EXISTS counts (
  day TEXT NOT NULL,
  name TEXT NOT NULL,
  key TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, name, key)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  email TEXT NOT NULL,
  about TEXT NOT NULL
);
