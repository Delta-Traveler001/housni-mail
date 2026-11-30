-- Keep the existing Google owner session as the single-person access gate,
-- while moving sender credentials into independently selectable account rows.
CREATE TABLE IF NOT EXISTS owner_sessions (
  session_hash TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO owner_sessions(session_hash, owner_hash, created_at)
SELECT session_hash, owner_hash, created_at FROM oauth_sessions;

CREATE TABLE IF NOT EXISTS gmail_accounts (
  account_id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  credential_ciphertext TEXT NOT NULL,
  credential_iv TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(owner_hash, email)
);

INSERT OR IGNORE INTO gmail_accounts(account_id, owner_hash, email, credential_ciphertext, credential_iv, created_at)
SELECT session_hash, owner_hash, '', credential_ciphertext, credential_iv, created_at FROM oauth_sessions;

ALTER TABLE tracked_emails ADD COLUMN sender_account_id TEXT;
ALTER TABLE tracked_emails ADD COLUMN sender_email TEXT NOT NULL DEFAULT '';

-- Preserve attribution for historical messages sent by the original owner account.
UPDATE tracked_emails
SET sender_account_id = (
  SELECT account_id FROM gmail_accounts
  WHERE gmail_accounts.owner_hash = tracked_emails.owner_hash
  ORDER BY gmail_accounts.created_at ASC LIMIT 1
)
WHERE sender_account_id IS NULL;

CREATE INDEX IF NOT EXISTS tracked_owner_sender_sent_at
  ON tracked_emails(owner_hash, sender_account_id, sent_at DESC);

DROP TABLE oauth_sessions;
