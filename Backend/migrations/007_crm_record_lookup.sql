CREATE INDEX IF NOT EXISTS crm_records_by_relation
    ON crm_records(account_id, kind, relation_id, sequence, id);
