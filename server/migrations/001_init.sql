-- workspace: начальная схема. Все суммы — целые микро-доллары (1 USD = 1 000 000).
-- Время — ISO-8601 UTC.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',
  locale TEXT NOT NULL DEFAULT 'ru',
  balance_micros INTEGER NOT NULL DEFAULT 0,
  spend_limit_micros INTEGER NOT NULL DEFAULT 5000000,
  is_local INTEGER NOT NULL DEFAULT 0,
  notify_email INTEGER NOT NULL DEFAULT 0,
  notify_push INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT,
  user_agent TEXT
);
CREATE INDEX idx_sessions_account ON sessions(account_id);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT,
  status TEXT NOT NULL DEFAULT 'online',
  token_hash TEXT NOT NULL,
  telemetry_json TEXT,
  projects_json TEXT,
  models_json TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_devices_account ON devices(account_id);

CREATE TABLE device_pairing (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  claimed_name TEXT,
  claimed_platform TEXT,
  device_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  claimed_at TEXT,
  confirmed_at TEXT,
  cancelled_at TEXT
);

CREATE TABLE device_tickets (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  ticket_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE provider_credentials (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  key_ciphertext TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, provider)
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL DEFAULT 'fixture',
  fixture_path TEXT,
  language TEXT NOT NULL DEFAULT 'javascript',
  default_branch TEXT NOT NULL DEFAULT 'main',
  created_at TEXT NOT NULL
);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  base_revision TEXT,
  path TEXT,
  dirty INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE machines (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  spec_json TEXT,
  price_json TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  metadata_json TEXT
);

CREATE TABLE agent_profiles (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  adapter TEXT NOT NULL,
  instructions TEXT NOT NULL,
  preferred_model_id TEXT,
  permissions_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id),
  workspace_id TEXT,
  machine_id TEXT,
  agent_profile_id TEXT,
  title TEXT NOT NULL,
  instruction TEXT NOT NULL,
  scenario TEXT NOT NULL DEFAULT 'demo_reading_list',
  executor TEXT NOT NULL,
  status TEXT NOT NULL,
  outcome TEXT,
  origin TEXT NOT NULL DEFAULT 'demo',
  model_id TEXT,
  model_label TEXT,
  model_provider TEXT,
  model_source TEXT,
  machine_kind TEXT,
  machine_label TEXT,
  limits_json TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  pricing_snapshot_json TEXT NOT NULL,
  base_revision TEXT,
  budget_micros INTEGER NOT NULL,
  reserved_micros INTEGER NOT NULL DEFAULT 0,
  cost_model_micros INTEGER NOT NULL DEFAULT 0,
  cost_compute_micros INTEGER NOT NULL DEFAULT 0,
  cost_storage_micros INTEGER NOT NULL DEFAULT 0,
  cost_total_micros INTEGER NOT NULL DEFAULT 0,
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  active_since TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  error TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  pause_requested INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT,
  result_json TEXT,
  UNIQUE(account_id, idempotency_key)
);
CREATE INDEX idx_runs_account_status ON runs(account_id, status);
CREATE INDEX idx_runs_active_since ON runs(account_id, active_since);

CREATE TABLE run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  UNIQUE(run_id, seq)
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  operation_hash TEXT NOT NULL,
  tool TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  decision TEXT,
  decided_at TEXT,
  decided_by_session TEXT,
  decision_key TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  result_json TEXT,
  resolution_note TEXT
);
CREATE INDEX idx_approvals_run ON approvals(run_id);
CREATE UNIQUE INDEX idx_approvals_pending ON approvals(run_id) WHERE status = 'pending';

CREATE TABLE run_operations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  operation_hash TEXT NOT NULL,
  argv_json TEXT NOT NULL,
  cwd TEXT,
  status TEXT NOT NULL,
  exit_code INTEGER,
  output TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(run_id, operation_hash)
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id TEXT,
  title TEXT NOT NULL,
  model_id TEXT,
  comparison_json TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  parent_id TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  model_id TEXT,
  model_label TEXT,
  branch_index INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'complete',
  error TEXT,
  usage_json TEXT,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  cost_source TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id);

CREATE TABLE usage_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  run_id TEXT,
  conversation_id TEXT,
  category TEXT NOT NULL,
  source TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_micros INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  billable INTEGER NOT NULL DEFAULT 0,
  project_id TEXT,
  machine_id TEXT,
  model_id TEXT,
  provider TEXT,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  metadata_json TEXT
);
CREATE INDEX idx_usage_account_time ON usage_entries(account_id, occurred_at);

CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  amount_micros INTEGER NOT NULL,
  balance_after_micros INTEGER NOT NULL,
  description TEXT NOT NULL,
  reference_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ledger_account ON ledger_entries(account_id, created_at);

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'test',
  current_period_end TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE payment_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  received_at TEXT NOT NULL,
  processed_at TEXT
);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  run_id TEXT,
  approval_id TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_notifications_account ON notifications(account_id, created_at);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE budget_holds (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  reference_id TEXT,
  amount_micros INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX idx_budget_holds_active ON budget_holds(account_id, released_at);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  run_id TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  leased_by TEXT,
  lease_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_status ON jobs(status, available_at);
CREATE UNIQUE INDEX idx_jobs_run ON jobs(run_id) WHERE run_id IS NOT NULL;
