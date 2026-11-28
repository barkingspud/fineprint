-- Track what was actually collected (or credited) for each posted correction,
-- so "found", "approved", "posted" and "collected" can be reported separately.
ALTER TABLE corrections ADD COLUMN collected_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE corrections ADD COLUMN collected_checked_at TEXT;
