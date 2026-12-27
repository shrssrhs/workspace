-- Дополнения: привязка устройств (claim/delivery), избранные модели, вложения чата, тестовые платежи.

ALTER TABLE device_pairing ADD COLUMN claim_token_hash TEXT;
ALTER TABLE device_pairing ADD COLUMN delivery_ciphertext TEXT;
ALTER TABLE device_pairing ADD COLUMN device_token_hint TEXT;

CREATE TABLE model_favorites (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, model_id)
);

CREATE TABLE chat_attachments (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  message_id TEXT,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_attachments_message ON chat_attachments(message_id);
CREATE INDEX idx_attachments_conversation ON chat_attachments(conversation_id);

CREATE TABLE test_payments (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  plan TEXT,
  amount_micros INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  event_id TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_test_payments_account ON test_payments(account_id, created_at);
