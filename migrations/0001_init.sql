-- WakeOnMail: users, their alerts, and match events. No email content is stored.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,            -- mail address is u-<slug>@<MAIL_DOMAIN>
  muse_address TEXT NOT NULL,
  muse_code_hash TEXT,                  -- sha256 of the code emailed to the Muse address
  muse_verified INTEGER NOT NULL DEFAULT 0, -- nothing is sent to an unverified Muse except that code
  gmail_address TEXT,
  gmail_token TEXT,                     -- refresh token, AES-GCM encrypted
  token_hash TEXT NOT NULL UNIQUE,      -- sha256 of the user's API/MCP token
  ntfy_topic TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  request TEXT NOT NULL,                -- the user's own words
  domains TEXT NOT NULL,                -- JSON array of sender domains
  keywords TEXT NOT NULL,               -- JSON array, used only in the Gmail query
  gmail_query TEXT NOT NULL,
  gmail_filter_id TEXT,
  condition TEXT NOT NULL,              -- yes/no question the AI answers per email
  action TEXT NOT NULL,                 -- what Muse should do, in the user's words
  subscription TEXT,                    -- JSON: how the store was told to email the user
  status TEXT NOT NULL DEFAULT 'waiting_for_sender', -- or 'sender_seen'
  fail_open INTEGER NOT NULL DEFAULT 1, -- alert anyway if the AI check fails
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX alerts_user ON alerts(user_id, enabled);

CREATE TABLE events (
  alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  outcome TEXT NOT NULL,                -- match | no_match | unverified
  check_ms INTEGER,                     -- time spent in the AI check
  total_ms INTEGER                      -- arrival at the Worker to alerts sent
);
CREATE INDEX events_alert ON events(alert_id, at);
