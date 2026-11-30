-- Link click tracking. Every link in a tracked email gets its own token, so a
-- click is attributed to one recipient and one destination.
-- Like open_events, only timestamps are stored: no IP address, no user agent.
CREATE TABLE IF NOT EXISTS tracked_links (
  id TEXT PRIMARY KEY,
  email_id TEXT NOT NULL REFERENCES tracked_emails(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  target_url TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_clicked_at TEXT,
  clicks INTEGER NOT NULL DEFAULT 0 CHECK (clicks >= 0)
);
CREATE INDEX IF NOT EXISTS tracked_links_email ON tracked_links(email_id);
CREATE INDEX IF NOT EXISTS tracked_links_token_hash ON tracked_links(token_hash);

CREATE TABLE IF NOT EXISTS click_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id TEXT NOT NULL REFERENCES tracked_links(id) ON DELETE CASCADE,
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS click_events_link ON click_events(link_id);
