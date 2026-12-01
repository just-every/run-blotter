-- An erased prospect keeps its pipeline stage and a value-free reference.
ALTER TABLE b_prospects ADD COLUMN erased_at TEXT;

ALTER TABLE b_retention_marks RENAME TO b_retention_marks_before_prospects;
CREATE TABLE b_retention_marks(
 id TEXT PRIMARY KEY, client_id TEXT REFERENCES b_clients(id),
 scope TEXT NOT NULL CHECK(scope IN ('client','job','file','engagement','export','invoice','signature','class','prospect')), target_id TEXT, class TEXT,
 kind TEXT NOT NULL CHECK(kind IN ('hold','retain')), until TEXT, owner TEXT, review_date TEXT,
 reason TEXT NOT NULL CHECK(reason<>''), placed_by TEXT NOT NULL, placed_at TEXT NOT NULL,
 released_by TEXT, released_at TEXT, release_reason TEXT,
 CHECK((kind='retain')=(until IS NOT NULL)), CHECK((released_by IS NULL)=(released_at IS NULL)),
 CHECK(kind<>'hold' OR (owner IS NOT NULL AND review_date IS NOT NULL)),
 CHECK((scope='class')=(class IS NOT NULL)),
 CHECK(CASE scope WHEN 'prospect' THEN client_id IS NULL AND target_id IS NOT NULL AND kind='hold'
                  WHEN 'class' THEN 1 ELSE client_id IS NOT NULL AND (scope='client' OR target_id IS NOT NULL) END)
);
INSERT INTO b_retention_marks SELECT * FROM b_retention_marks_before_prospects;
DROP TABLE b_retention_marks_before_prospects;
CREATE INDEX b_retention_marks_client ON b_retention_marks(client_id,released_at);
CREATE INDEX b_retention_marks_prospect ON b_retention_marks(target_id,released_at) WHERE scope='prospect';

-- Unconverted prospects have no client row. Use the existing attributed receipt and step history.
ALTER TABLE b_client_erasures RENAME TO b_client_erasures_before_prospects;
ALTER TABLE b_client_erasure_steps RENAME TO b_client_erasure_steps_before_prospects;
CREATE TABLE b_client_erasures(
 id TEXT PRIMARY KEY, client_id TEXT REFERENCES b_clients(id), client_ref TEXT NOT NULL,
 subject_kind TEXT NOT NULL DEFAULT 'client' CHECK(subject_kind IN ('client','contact','prospect')), subject_id TEXT, request_id TEXT,
 reason TEXT NOT NULL, plan_hash TEXT NOT NULL, requested_by TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL,
 counts TEXT NOT NULL CHECK(json_valid(counts)), retained TEXT NOT NULL CHECK(json_valid(retained)), journal_epoch INTEGER NOT NULL,
 CHECK(client_id IS NOT NULL OR (subject_kind='prospect' AND subject_id IS NOT NULL))
);
CREATE TABLE b_client_erasure_steps(
 erasure_id TEXT NOT NULL REFERENCES b_client_erasures(id), ordinal INTEGER NOT NULL, table_name TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('redact','delete','cascade')), label TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(erasure_id,ordinal)
);
INSERT INTO b_client_erasures SELECT * FROM b_client_erasures_before_prospects;
INSERT INTO b_client_erasure_steps SELECT * FROM b_client_erasure_steps_before_prospects;
DROP TABLE b_client_erasure_steps_before_prospects;
DROP TABLE b_client_erasures_before_prospects;
CREATE INDEX b_client_erasures_client ON b_client_erasures(client_id);
CREATE UNIQUE INDEX b_prospect_erasure_receipt ON b_client_erasures(subject_id) WHERE subject_kind='prospect' AND client_id IS NULL;

CREATE TRIGGER b_agent_door_client_erasure BEFORE INSERT ON b_client_erasures
WHEN EXISTS(SELECT 1 FROM b_agent_door_custody WHERE retained=1)
BEGIN SELECT RAISE(ABORT,'agent evidence custody hold: client erasure requires atomic retained-artifact redaction'); END;
