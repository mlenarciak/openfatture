-- Install once on a durable database. Keep a single database for all manual and scheduled senders.
CREATE TABLE openfatture_dispatch (
    source_key CHAR(64) PRIMARY KEY,
    number_key CHAR(64) NOT NULL UNIQUE,
    job_digest CHAR(64) NOT NULL,
    phase VARCHAR(32) NOT NULL,
    review_hash CHAR(64),
    invoice_id VARCHAR(40) UNIQUE,
    approval_digest CHAR(64),
    renewal_digest CHAR(64),
    draft_version INTEGER,
    sealed_version INTEGER,
    sealed_sha256 CHAR(64),
    last_status VARCHAR(32),
    sdi_id VARCHAR(18),
    version INTEGER NOT NULL,
    changed_at VARCHAR(30) NOT NULL
);
