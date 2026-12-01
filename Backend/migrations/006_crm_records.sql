CREATE TABLE IF NOT EXISTS crm_records (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    relation_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    payload_encrypted TEXT NOT NULL,
    PRIMARY KEY(account_id, kind, id)
);
