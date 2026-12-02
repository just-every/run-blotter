-- The firm publishes one native consultation schedule. Bookings are the
-- calendar commitments and link to the client through the original prospect.
CREATE TABLE b_consultation_slots(
 id TEXT PRIMARY KEY, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL CHECK(ends_at>starts_at),
 time_zone TEXT NOT NULL, published_by TEXT NOT NULL, published_at TEXT NOT NULL,
 withdrawn_at TEXT
);
CREATE INDEX b_consultation_slots_start ON b_consultation_slots(starts_at) WHERE withdrawn_at IS NULL;

CREATE TABLE b_prospect_consultations(
 prospect_id TEXT PRIMARY KEY REFERENCES b_prospects(id),
 slot_id TEXT NOT NULL UNIQUE REFERENCES b_consultation_slots(id),
 booked_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0)
);

-- Private link credentials are installation-local and excluded from archives.
CREATE TABLE b_prospect_consultation_links(
 prospect_id TEXT PRIMARY KEY REFERENCES b_prospects(id),
 digest TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL
);
