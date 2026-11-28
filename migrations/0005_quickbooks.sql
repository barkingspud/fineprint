-- The QuickBooks connection. Tokens are encrypted with QBO_TOKEN_KEY (AES-GCM)
-- before they are stored; the key itself is a Worker secret, never in the database.
CREATE TABLE qbo_connection (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  realm_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  tokens_iv TEXT NOT NULL,
  tokens_ciphertext TEXT NOT NULL,
  connected_by TEXT NOT NULL,
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One-time values that tie the QuickBooks redirect back to the person who started it.
CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
