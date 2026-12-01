use std::collections::BTreeMap;

use axum::http::{header, HeaderMap, StatusCode};
use serde_json::{json, Value};

use super::{bad, conflict, field, missing, text, unavailable, ApiError, Crm, Params, Reply, Result};
use crate::auth::{clients::client_aad, crypto::{decrypt_value, encrypt_value, random_id}};

const LOAD: &str = "
SELECT kind,id,relation_id,revision,CAST(sequence AS TEXT),payload_encrypted
FROM crm_records WHERE account_id=?1
UNION ALL
SELECT 'legacy-client',id,'','legacy',CAST(-rowid AS TEXT),payload_encrypted
FROM crm_clients AS old WHERE account_id=?1
AND NOT EXISTS (SELECT 1 FROM crm_records AS updated
    WHERE updated.account_id=?1 AND updated.kind='client' AND updated.id=old.id)
";

const WRITE: &str = "
WITH allowed AS MATERIALIZED (
    SELECT account_id FROM auth_sessions
    WHERE token_digest=?1 AND account_id=?2 AND expires_at>unixepoch()
    AND COALESCE((SELECT revision FROM crm_records WHERE account_id=?2
                  AND kind='account' AND id='revision'),'')=?3
)
INSERT INTO crm_records(account_id,kind,id,relation_id,revision,sequence,payload_encrypted)
SELECT allowed.account_id, json_extract(j.value,'$[0]'), json_extract(j.value,'$[1]'),
       json_extract(j.value,'$[2]'), json_extract(j.value,'$[3]'),
       json_extract(j.value,'$[4]'), json_extract(j.value,'$[5]')
FROM allowed CROSS JOIN json_each(?4) AS j WHERE true
ON CONFLICT(account_id,kind,id) DO UPDATE SET relation_id=excluded.relation_id,
    revision=excluded.revision, sequence=excluded.sequence, payload_encrypted=excluded.payload_encrypted
RETURNING kind
";

#[derive(Clone)]
pub struct Entry {
    pub id: String,
    pub relation: String,
    pub revision: String,
    pub value: Value,
    sequence: i64,
}

#[derive(Clone)]
pub struct Records {
    entries: BTreeMap<(String, String), Entry>,
    writes: BTreeMap<(String, String), Entry>,
    revision: String,
    sequence: i64,
}

pub struct Operation {
    id: String,
    fingerprint: String,
}

fn aad(account: &str, kind: &str, id: &str, relation: &str, revision: &str) -> String {
    format!("crm:v1:{account}:{kind}:{id}:{relation}:{revision}")
}

pub fn operation(headers: &HeaderMap, path: &str, params: &Params, body: &Value) -> Result<Option<Operation>> {
    let Some(key) = headers.get("idempotency-key") else { return Ok(None); };
    let key = key.to_str().map_err(|_| bad())?;
    if key.is_empty() || key.len() > 96 || !key.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)) {
        return Err(bad());
    }
    let id = digest(format!("{path}:{key}").as_bytes());
    let query: BTreeMap<_, _> = params.iter().collect();
    let fingerprint = digest(json!([query, body]).to_string().as_bytes());
    Ok(Some(Operation { id, fingerprint }))
}

pub(super) fn digest(value: &[u8]) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    URL_SAFE_NO_PAD.encode(hmac_sha256::Hash::hash(value))
}

impl Records {
    pub async fn load(state: &Crm, account: &str) -> Result<Self> {
        let rows = state.auth.store.all::<6, 1>(LOAD, [account]).await.map_err(unavailable)?;
        let mut result = Self { entries: BTreeMap::new(), writes: BTreeMap::new(), revision: String::new(), sequence: 0 };
        for [kind, id, relation, revision, sequence, encrypted] in rows {
            if kind == "account" {
                result.revision = revision;
                continue;
            }
            let sequence: i64 = sequence.parse().map_err(unavailable)?;
            result.sequence = result.sequence.max(sequence);
            let associated = if kind == "legacy-client" { client_aad(account, &id) } else { aad(account, &kind, &id, &relation, &revision) };
            let plaintext = decrypt_value(&state.cipher, &associated, &encrypted).map_err(unavailable)?;
            let mut value: Value = serde_json::from_str(&plaintext).map_err(unavailable)?;
            let key = if kind == "legacy-client" {
                value = legacy_profile(&id, &value);
                "client".to_string()
            } else { kind };
            if !value.is_null() {
                result.entries.insert((key, id.clone()), Entry { id, relation, revision, value, sequence });
            }
        }
        Ok(result)
    }

    pub fn get(&self, kind: &str, id: &str) -> Option<&Entry> {
        self.entries.get(&(kind.to_owned(), id.to_owned()))
    }

    pub fn require(&self, kind: &str, id: &str) -> Result<&Entry> {
        self.get(kind, id).ok_or_else(missing)
    }

    pub fn list(&self, kind: &str, relation: Option<&str>) -> Vec<&Entry> {
        let mut entries: Vec<_> = self.entries.iter().filter(|((key, _), entry)| {
            key == kind && relation.map_or(true, |id| entry.relation == id)
        }).map(|(_, entry)| entry).collect();
        entries.sort_unstable_by(|a, b| b.sequence.cmp(&a.sequence).then_with(|| a.id.cmp(&b.id)));
        entries
    }

    pub fn put(&mut self, kind: &str, id: &str, relation: &str, value: Value) -> Result<String> {
        let key = (kind.to_owned(), id.to_owned());
        let revision = random_id::<16>().map_err(unavailable)?;
        let sequence = match self.entries.get(&key) {
            Some(entry) => entry.sequence,
            None => { self.sequence += 1; self.sequence }
        };
        let entry = Entry { id: id.to_owned(), relation: relation.to_owned(), revision: revision.clone(), value, sequence };
        if entry.value.is_null() { self.entries.remove(&key); }
        else { self.entries.insert(key.clone(), entry.clone()); }
        self.writes.insert(key, entry);
        Ok(revision)
    }

    pub fn remove(&mut self, kind: &str, id: &str) -> Result<()> {
        self.put(kind, id, "", Value::Null).map(|_| ())
    }

    pub fn changed(&self) -> bool { !self.writes.is_empty() }

    pub fn replay(&self, op: &Operation) -> Result<Option<Reply>> {
        let Some(entry) = self.get("operation", &op.id) else { return Ok(None); };
        let record = &entry.value;
        if text(record, "fingerprint") != op.fingerprint {
            return Err(conflict("A chave de operação já foi usada com outro conteúdo."));
        }
        let status = StatusCode::from_u16(record["status"].as_u64().unwrap_or(0) as u16).map_err(unavailable)?;
        Ok(Some(Reply {
            body: record["body"].clone(),
            status,
            revision: record["revision"].as_str().map(str::to_owned),
            removed: record["removed"].as_bool().unwrap_or_default(),
        }))
    }

    pub fn remember(&mut self, op: &Operation, reply: &Reply) -> Result<()> {
        self.put("operation", &op.id, "", json!({
            "fingerprint":op.fingerprint,"body":reply.body,"status":reply.status.as_u16(),
            "revision":reply.revision,"removed":reply.removed,
        })).map(|_| ())
    }

    pub async fn commit(&self, state: &Crm, account: &str, session: &str) -> Result<bool> {
        let mut rows = Vec::with_capacity(self.writes.len() + 1);
        for ((kind, _), entry) in &self.writes {
            let associated = aad(account, kind, &entry.id, &entry.relation, &entry.revision);
            let encrypted = encrypt_value(&state.cipher, &associated, &entry.value.to_string()).map_err(unavailable)?;
            rows.push(json!([kind,entry.id,entry.relation,entry.revision,entry.sequence,encrypted]));
        }
        rows.push(json!(["account","revision","",random_id::<16>().map_err(unavailable)?,self.sequence,""]));
        let batch = serde_json::to_string(&rows).map_err(unavailable)?;
        let result = state.auth.store.all::<1, 4>(WRITE, [session, account, &self.revision, &batch]).await.map_err(unavailable)?;
        Ok(result.iter().any(|[kind]| kind == "account"))
    }
}

pub fn match_revision(headers: &HeaderMap, entry: &Entry) -> Result<()> {
    match headers.get(header::IF_MATCH).and_then(|value| value.to_str().ok()) {
        Some(tag) if tag == format!("\"{}\"", entry.revision) => Ok(()),
        Some(_) => Err(ApiError::new(StatusCode::PRECONDITION_FAILED, "stale_revision", "O registro foi alterado. Recarregue e tente novamente.")),
        None => Err(ApiError::new(StatusCode::PRECONDITION_REQUIRED, "revision_required", "Consulte a revisão do registro antes de alterar.")),
    }
}

pub const CONTACT_FIELDS: &[&str] = &["company","name","role","email","phone","location","notes","segment","products","audience","size","digitalPresence","status","nextContact","interests","goals","needs","difficulties"];
pub const STORE_FIELDS: &[&str] = &["improvements","positioning","audience","needs"];
pub const OWNER_FIELDS: &[&str] = &["objections","goals","interests","behavior","challenges","communication","priorities","motivations"];

pub fn legacy_profile(id: &str, flat: &Value) -> Value {
    let mut contact = json!({"id":id});
    for key in CONTACT_FIELDS { contact[*key] = json!(text(flat, key)); }
    contact["name"] = contact["company"].clone();
    if text(&contact, "status").is_empty() { contact["status"] = json!("Prospect"); }
    json!({"contact":contact,"persona":{"id":id,"store":{"improvements":flat["improvements"],"positioning":flat["positioning"]},"owner":{"objections":flat["objections"]}}})
}

pub fn merge_text(target: &mut Value, input: &Value, keys: &[&'static str]) -> Result<()> {
    let fields = input.as_object().ok_or_else(|| field("record", "Informe um objeto válido."))?;
    for (key, value) in fields {
        let key = keys.iter().copied().find(|allowed| *allowed == key.as_str())
            .ok_or_else(|| field("record", "O registro contém um campo desconhecido."))?;
        let value = value.as_str().ok_or_else(|| field(key, "Informe um texto."))?.trim();
        let max = match key {
            "company" | "name" | "title" | "segment" | "role" | "location" => 200,
            "email" => 254,
            "phone" => 40,
            "message" | "reply" => 12_000,
            _ => 4_000,
        };
        if value.chars().count() > max { return Err(field(key, "O valor excede o tamanho permitido.")); }
        target[key] = json!(value);
    }
    Ok(())
}

pub fn choices(value: &Value, key: &'static str, choices: &[&str], optional: bool) -> Result<()> {
    let value = text(value, key);
    if choices.contains(&value) || (optional && value.is_empty()) { Ok(()) }
    else { Err(field(key, "Selecione uma opção válida.")) }
}
