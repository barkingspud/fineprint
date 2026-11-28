-- Corrections become "stale" when the terms or policy they were drafted from change
-- before they are posted. SQLite can't alter a CHECK constraint, so rebuild the table.
-- The contract, terms version and policy version are copied into columns so they can be
-- checked and queried without parsing JSON.

CREATE TABLE corrections_new (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES review_runs(id),
  customer_id TEXT NOT NULL,
  contract_id TEXT NOT NULL,
  terms_version INTEGER NOT NULL,
  policy_version TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('supplemental_invoice', 'credit_memo')),
  total_cents INTEGER NOT NULL,
  approver_role TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'posted', 'stale')),
  draft_json TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  stale_reason TEXT,
  posted_ref TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO corrections_new (id, run_id, customer_id, contract_id, terms_version, policy_version, type, total_cents,
  approver_role, status, draft_json, decided_by, decided_at, decision_note, posted_ref, created_at)
SELECT id, run_id, customer_id, json_extract(draft_json, '$.contractId'), json_extract(draft_json, '$.termsVersion'),
  json_extract(draft_json, '$.policyVersion'), type, total_cents, approver_role, status, draft_json, decided_by,
  decided_at, decision_note, posted_ref, created_at
FROM corrections;

DROP TABLE corrections;
ALTER TABLE corrections_new RENAME TO corrections;
CREATE INDEX idx_corrections_status ON corrections(status);
CREATE INDEX idx_corrections_contract ON corrections(contract_id, status);
