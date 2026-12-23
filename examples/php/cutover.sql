-- Optional. Install once in the shared source database. MySQL requires InnoDB.
-- There is deliberately no default route, destructive reset or reverse transfer.
CREATE TABLE openfatture_route (
    issuer_key CHAR(64) PRIMARY KEY,
    binding_key CHAR(64) NOT NULL,
    phase VARCHAR(16) NOT NULL,
    version BIGINT NOT NULL
);
CREATE TABLE openfatture_route_event (
    evidence CHAR(64) PRIMARY KEY,
    issuer_key CHAR(64) NOT NULL,
    version BIGINT NOT NULL,
    operation VARCHAR(32) NOT NULL,
    facts_digest CHAR(64) NOT NULL,
    recorded_at VARCHAR(30) NOT NULL,
    UNIQUE (issuer_key, version)
);
CREATE TABLE openfatture_opening (
    register_key CHAR(64) PRIMARY KEY,
    first_number INTEGER NOT NULL,
    not_before CHAR(10) NOT NULL
);
CREATE TABLE openfatture_route_source (
    source_key CHAR(64) PRIMARY KEY,
    issuer_key CHAR(64) NOT NULL,
    provider VARCHAR(16) NOT NULL,
    job_digest CHAR(64),
    number_key CHAR(64) UNIQUE,
    permission CHAR(64)
);
CREATE TABLE openfatture_legacy_intent (
    source_key CHAR(64) NOT NULL,
    issuer_key CHAR(64) NOT NULL,
    operation VARCHAR(16) NOT NULL,
    resolved INTEGER NOT NULL,
    PRIMARY KEY (source_key, operation)
);
CREATE INDEX openfatture_legacy_pending ON openfatture_legacy_intent (issuer_key, resolved);
