-- Webhook alerts: a private address other services call. Looked up by hash; kept encrypted so it can be shown again.
ALTER TABLE alerts ADD COLUMN source TEXT NOT NULL DEFAULT 'email'; -- or 'webhook'
ALTER TABLE alerts ADD COLUMN hook_hash TEXT;
ALTER TABLE alerts ADD COLUMN hook_secret TEXT;
CREATE UNIQUE INDEX alerts_hook ON alerts(hook_hash);

-- Setup progress: when Muse last used the connector, and the practice alert.
ALTER TABLE users ADD COLUMN mcp_seen_at INTEGER;
ALTER TABLE users ADD COLUMN practice_ref TEXT;
ALTER TABLE users ADD COLUMN practice_sent_at INTEGER;
ALTER TABLE users ADD COLUMN practice_done_at INTEGER;
-- Accounts from before this column already have their connector details.
UPDATE users SET mcp_seen_at = created_at WHERE muse_verified = 1;

-- Sign-in codes sent to a Muse address. An account is only created once a code is entered.
CREATE TABLE codes (
  id TEXT PRIMARY KEY,
  muse_address TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX codes_address ON codes(muse_address, created_at);
