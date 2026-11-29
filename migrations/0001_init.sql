-- sendvia.me initial D1 schema
-- Apply with: npx wrangler d1 migrations apply DB --remote

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  email_validated INTEGER NOT NULL DEFAULT 0,
  verification_token_hash TEXT,
  verification_token_expires_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_users_verification_token_hash
  ON users (verification_token_hash);

CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- reMarkable cloud device token (long-lived). Never returned by the API.
  device_token TEXT NOT NULL,
  -- Unique per-device delivery address, e.g. word-word-word-word-word@in.sendvia.me
  email_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
  registered INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_devices_user_id ON devices (user_id);

CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('delivered', 'failed')),
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_deliveries_device_id_created_at
  ON deliveries (device_id, created_at DESC);
