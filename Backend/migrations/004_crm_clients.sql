CREATE TABLE IF NOT EXISTS crm_clients (
    id TEXT NOT NULL PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    payload_encrypted TEXT NOT NULL
);
