-- Keep the pre-erasure lost stage and preserve existing client hold and receipt
-- schemas so practice archives can cross this migration without dropping fields.
ALTER TABLE b_prospects ADD COLUMN erased_at TEXT;

CREATE TABLE b_prospect_holds(
 id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL REFERENCES b_prospects(id),
 owner TEXT NOT NULL, review_date TEXT NOT NULL, reason TEXT NOT NULL CHECK(reason<>''),
 placed_by TEXT NOT NULL, placed_at TEXT NOT NULL,
 released_by TEXT, released_at TEXT, release_reason TEXT,
 CHECK((released_by IS NULL)=(released_at IS NULL))
);
CREATE INDEX b_prospect_holds_prospect ON b_prospect_holds(prospect_id,released_at);

CREATE TABLE b_prospect_erasures(
 id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL UNIQUE REFERENCES b_prospects(id),
 reason TEXT NOT NULL, plan_hash TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL,
 steps TEXT NOT NULL CHECK(json_valid(steps)), retained TEXT NOT NULL CHECK(json_valid(retained)),
 journal_epoch INTEGER NOT NULL
);
