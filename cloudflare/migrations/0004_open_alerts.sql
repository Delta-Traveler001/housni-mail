-- Alert bookkeeping. The unique key is what stops two simultaneous pixel loads
-- from sending the same alert twice: the second insert is ignored.
CREATE TABLE IF NOT EXISTS sent_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_id TEXT NOT NULL REFERENCES tracked_emails(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(email_id, kind)
);
CREATE INDEX IF NOT EXISTS sent_alerts_email ON sent_alerts(email_id);
