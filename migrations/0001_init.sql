-- Fine Print schema. Money is integer cents. JSON columns hold domain objects.

CREATE TABLE contract_documents (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  title TEXT NOT NULL,
  r2_key TEXT,
  text TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX idx_documents_contract ON contract_documents(contract_id);

-- Every version of a contract's terms. Only one confirmed version per contract at a time.
CREATE TABLE contract_terms (
  contract_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  customer_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed', 'superseded')),
  terms_json TEXT NOT NULL,
  check_json TEXT,
  drafted_by TEXT NOT NULL,
  drafted_at TEXT NOT NULL,
  confirmed_by TEXT,
  confirmed_at TEXT,
  PRIMARY KEY (contract_id, version)
);
CREATE INDEX idx_terms_customer ON contract_terms(customer_id, status);

CREATE TABLE review_runs (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  contract_id TEXT,
  terms_version INTEGER,
  policy_version TEXT NOT NULL,
  as_of TEXT NOT NULL,
  leak_cents INTEGER NOT NULL,
  overbill_cents INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  run_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE corrections (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES review_runs(id),
  customer_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('supplemental_invoice', 'credit_memo')),
  total_cents INTEGER NOT NULL,
  approver_role TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'posted')),
  draft_json TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  posted_ref TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_corrections_status ON corrections(status);

-- Append-only, hash-chained audit log. Each row's hash covers the previous row's hash,
-- so editing or deleting any past row breaks the chain from that point on.
CREATE TABLE audit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  subject TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);

CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
