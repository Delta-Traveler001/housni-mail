CREATE TABLE IF NOT EXISTS oauth_sessions (
  session_hash TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  credential_ciphertext TEXT NOT NULL,
  credential_iv TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tracked_emails (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  last_opened_at TEXT,
  opens INTEGER NOT NULL DEFAULT 0 CHECK (opens >= 0),
  gmail_message_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('sending','sent','uncertain')),
  UNIQUE(owner_hash, idempotency_key)
);
CREATE INDEX IF NOT EXISTS tracked_owner_sent_at ON tracked_emails(owner_hash, sent_at DESC);
CREATE INDEX IF NOT EXISTS tracked_token_hash ON tracked_emails(token_hash);

CREATE TABLE IF NOT EXISTS open_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_id TEXT NOT NULL REFERENCES tracked_emails(id) ON DELETE CASCADE,
  occurred_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS send_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS send_attempt_owner_time ON send_attempts(owner_hash, created_at);
