-- Investigations of review exceptions. The agent's proposed report and the
-- verdict that stands after the deterministic checks are both kept.
CREATE TABLE investigations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES review_runs(id),
  customer_id TEXT NOT NULL,
  code TEXT NOT NULL,
  finding_indexes TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('supported', 'explained', 'escalate')),
  proposed_json TEXT,
  final_json TEXT NOT NULL,
  overruled TEXT,
  checks_json TEXT NOT NULL,
  model TEXT,
  tool_calls INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_investigations_run ON investigations(run_id);
