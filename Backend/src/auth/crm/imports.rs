use std::collections::{HashMap, HashSet};

use axum::http::StatusCode;
use serde_json::{json, Value};

use super::{analysis::{day, events, history, reply_day, searchable}, bad,
    commands::{conversation, id, marker_id, object, profile, put_conversation, CHANNELS, CONVERSATION_FIELDS, STAGES},
    conflict, field, records::Records, text, ApiError, Params, Reply, Result};

fn preview(params: &Params) -> Result<bool> {
    match params.get("mode").map(String::as_str) {
        Some("preview") => Ok(true),
        Some("commit") => Ok(false),
        _ => Err(field("mode","Selecione prévia ou confirmação.")),
    }
}

fn large() -> ApiError {
    ApiError::new(StatusCode::PAYLOAD_TOO_LARGE,"payload_too_large","O lote excede o limite de 500 registros.")
}

fn client_keys(contact: &Value) -> (String, (String, String)) {
    (text(contact,"email").trim().to_lowercase(),
        (searchable(text(contact,"name")),searchable(text(contact,"company"))))
}

fn message_key(date: &str, time: &str, kind: &str, body: &str, channel: &str) -> [String;5] {
    [date.to_owned(),time.strip_suffix(":00").filter(|v| v.len()==5).unwrap_or(time).to_owned(),
        kind.to_owned(),body.trim().replace("\r\n","\n").replace('\r',"\n"),channel.to_owned()]
}

fn csv_conversation(row: &Value, client: &str, id: &str, today: &str, clock: &str) -> Result<(Value,[String;5])> {
    object(row,&["date","time","kind","text","channel"])?;
    let date = text(row,"date");
    let time = text(row,"time");
    let message = text(row,"text").trim().replace("\r\n","\n").replace('\r',"\n");
    let kind = match searchable(text(row,"kind")).as_str() {
        "sent" | "enviada" | "enviado" | "eu" => "sent",
        "received" | "recebida" | "recebido" | "cliente" => "received",
        _ => return Err(field("kind","Informe Enviada ou Recebida.")),
    };
    let raw = searchable(text(row,"channel"));
    let channel = if raw.is_empty() { CHANNELS[0] } else {
        CHANNELS.iter().copied().filter(|key| *key != "Observação")
            .find(|key| searchable(key) == raw).ok_or_else(|| field("channel","Selecione um canal válido."))?
    };
    if date > today || date == today && time.get(..5).is_some_and(|t| t > clock) {
        return Err(field("date","A mensagem não pode estar no futuro."));
    }
    let input = if kind == "sent" { json!({"date":date,"time":time,"message":message,"channel":channel}) }
        else { json!({"date":date,"replyTime":time,"reply":message,"channel":channel}) };
    Ok((conversation(id,client,None,&input)?,message_key(date,time,kind,&message,channel)))
}

pub fn csv(db: &mut Records, client: Option<&str>, params: &Params, body: &Value, today: &str, clock: &str) -> Result<Reply> {
    let preview = preview(params)?;
    object(body,&["rows"]).map_err(|_| bad())?;
    let rows = body["rows"].as_array().ok_or_else(bad)?;
    if rows.len() > 500 { return Err(large()); }
    if let Some(client) = client { db.require("client",client)?; }
    let mut email = HashSet::new();
    let mut names = HashSet::new();
    let mut messages = HashSet::new();
    if let Some(client) = client {
        messages.extend(events(db,client).into_iter().filter(|event| matches!(text(event,"kind"),"sent"|"received"))
            .map(|event| message_key(text(&event,"date"),text(&event,"time"),text(&event,"kind"),text(&event,"text"),text(&event,"channel"))));
    } else {
        for entry in db.list("client",None) {
            let (mail,pair) = client_keys(&entry.value["contact"]);
            if !mail.is_empty() { email.insert(mail); }
            names.insert(pair);
        }
    }
    let mut numbers = HashSet::new();
    let mut result = Vec::new();
    let (mut valid,mut duplicates,mut invalid) = (0,0,0);
    for row in rows {
        object(row,&["line","value"]).map_err(|_| bad())?;
        let line = row["line"].as_u64().filter(|line| *line > 0 && numbers.insert(*line)).ok_or_else(bad)?;
        let input = row.get("value").ok_or_else(bad)?;
        let key = id()?;
        let checked = match client {
            Some(client) => csv_conversation(input,client,&key,today,clock)
                .map(|(value,signature)| (!messages.insert(signature),value)),
            None => profile(&key,None,input,true).and_then(|value| {
                let email_value = text(&value["contact"],"email");
                if !email_value.is_empty() && crate::auth::validation::normalize_email(email_value).is_none() {
                    return Err(field("email","Informe um e-mail válido."));
                }
                let (mail,pair) = client_keys(&value["contact"]);
                let duplicate = names.contains(&pair) || !mail.is_empty() && email.contains(&mail);
                if !duplicate { names.insert(pair); if !mail.is_empty() { email.insert(mail); } }
                Ok((duplicate,value))
            }),
        };
        match checked {
            Err(error) => { invalid += 1; result.push(json!({"line":line,"status":"invalid","reason":error.detail()})); }
            Ok((true,_)) => { duplicates += 1; result.push(json!({"line":line,"status":"duplicate","reason":"O registro já consta no lote ou no CRM."})); }
            Ok((false,value)) => {
                valid += 1;
                if preview { result.push(json!({"line":line,"status":"valid"})); }
                else {
                    if client.is_some() { put_conversation(db,value)?; }
                    else { db.put("client",&key,"",value)?; }
                    result.push(json!({"line":line,"status":"inserted","id":key}));
                }
            }
        }
    }
    Ok(Reply::ok(json!({"valid":valid,"duplicates":duplicates,"invalid":invalid,
        "inserted":if preview {0} else {valid},"rows":result})))
}

const COLLECTIONS: &[(&str,&str)] = &[("contacts","client"),("personas","persona"),("conversations","conversation"),
    ("noReplyDays","marker"),("opportunities","opportunity"),("examples","example")];

fn fields(item: &Value, allowed: &[&str]) -> Value {
    Value::Object(item.as_object().into_iter().flatten().filter(|(key,_)| allowed.contains(&key.as_str()))
        .map(|(key,value)|(key.clone(),value.clone())).collect())
}

fn mapped<'a>(ids: &'a HashMap<(String,String),String>, collection: &str, local: &str) -> Option<&'a str> {
    ids.get(&(collection.to_owned(),local.to_owned())).map(String::as_str)
}

pub fn legacy(db: &mut Records, params: &Params, body: &Value, today: &str) -> Result<Reply> {
    let preview = preview(params)?;
    object(body,&["sourceVersion","importId","data"])?;
    let version = text(body,"sourceVersion");
    let import = text(body,"importId");
    if version.is_empty() || import.is_empty() || version.len()>96 || import.len()>96 || import.contains(':') {
        return Err(field("importId","Informe uma identificação válida para a recuperação."));
    }
    let import_key = format!("{version}:{import}");
    if let Some(saved) = db.get("legacy-map",&import_key) {
        if saved.value["payloadHash"] != json!(super::records::digest(body["data"].to_string().as_bytes())) {
            return Err(conflict("A identificação da recuperação já pertence a outro acervo."));
        }
        return Ok(Reply::ok(saved.value["report"].clone()));
    }
    let data = body["data"].as_object().ok_or_else(|| field("data","Informe um acervo válido."))?;
    let rows = |collection: &str| -> Result<&Vec<Value>> {
        data.get(collection).and_then(Value::as_array).ok_or_else(|| field("data","As coleções devem ser listas."))
    };
    let mut total = 0;
    for (collection,_) in COLLECTIONS { total += rows(collection)?.len(); }
    if total > 500 { return Err(large()); }
    let mut working = db.clone();
    let mut ids = HashMap::new();
    let mut counts = json!({});
    let mut issues = Vec::new();
    let mut new_clients = HashSet::new();
    for (collection,kind) in COLLECTIONS.iter().copied() {
        let mut seen = HashSet::new();
        let (mut accepted,mut skipped,mut conflicts) = (0,0,0);
        for item in rows(collection)? {
            let original = if kind == "marker" { format!("{}:{}",text(item,"contactId"),text(item,"date")) }
                else { text(item,"id").to_owned() };
            if original.is_empty() || original.len()>200 {
                skipped += 1;
                issues.push(json!({"collection":collection,"reason":"Identificação local ausente ou inválida."}));
                continue;
            }
            if !seen.insert(original.clone()) { return Err(conflict("Há registros locais com a mesma identificação.")); }
            let remote = id()?;
            let client = mapped(&ids,"contacts",text(item,"contactId")).unwrap_or("");
            let result = (|| -> Result<String> {
                match kind {
                    "client" => {
                        let value = profile(&remote,None,&json!({"contact":fields(item,super::records::CONTACT_FIELDS)}),true)?;
                        let (email,pair) = client_keys(&value["contact"]);
                        if !new_clients.insert((email.clone(),pair.clone())) ||
                            working.list("client",None).iter().any(|entry| {
                                let (old_mail,old_pair) = client_keys(&entry.value["contact"]);
                                (!email.is_empty() && email == old_mail) || pair == old_pair
                            }) {
                            return Ok(String::new());
                        }
                        working.put(kind,&remote,"",value)?;
                    }
                    "persona" => {
                        let target = mapped(&ids,"contacts",&original).ok_or_else(|| field("id","Cliente de origem indisponível."))?;
                        let saved = &working.require("client",target)?.value;
                        let value = profile(target,Some(saved),&json!({"persona":fields(item,&["store","owner"])}),true)?;
                        working.put("client",target,"",value)?;
                        return Ok(target.to_owned());
                    }
                    "conversation" => {
                        working.require("client",client)?;
                        let value = conversation(&remote,client,None,&fields(item,CONVERSATION_FIELDS))?;
                        if text(&value,"date") > today || reply_day(&value) > today { return Err(field("date","A conversa está no futuro.")); }
                        put_conversation(&mut working,value)?;
                    }
                    "marker" => {
                        working.require("client",client)?;
                        let date = text(item,"date");
                        if day(date).is_none() || date > today { return Err(field("date","Informe uma data válida.")); }
                        if history(&working,client).iter().any(|entry| reply_day(&entry.value)==date) { return Ok(String::new()); }
                        let target = marker_id(client,date);
                        working.put(kind,&target,client,json!({"contactId":client,"date":date}))?;
                        return Ok(target);
                    }
                    "opportunity" => {
                        working.require("client",client)?;
                        let stage = text(item,"stage");
                        let title = text(item,"title").trim();
                        let notes = text(item,"notes");
                        let changes = item["changes"].as_array().ok_or_else(bad)?;
                        if !STAGES.contains(&stage) || title.is_empty() || title.chars().count()>200 || notes.chars().count()>4000 ||
                            changes.last().is_none_or(|last| text(last,"stage") != stage) ||
                            changes.iter().any(|change| !STAGES.contains(&text(change,"stage")) || day(text(change,"date")).is_none() || text(change,"date")>today) ||
                            changes.windows(2).any(|w| text(&w[0],"date")>text(&w[1],"date")) {
                            return Err(field("changes","As etapas locais são inválidas."));
                        }
                        working.put(kind,&remote,client,json!({"id":remote,"contactId":client,"stage":stage,
                            "title":title,"notes":notes,"changes":changes}))?;
                    }
                    _ => {
                        if !text(item,"contactId").is_empty() { working.require("client",client)?; }
                        let mut value = fields(item,&["title","outcome","outcomeDate","date","channel","time","message","reply",
                            "replyDate","replyTime","objections","interests","notes","context"]);
                        let outcome = text(&value,"outcome");
                        if text(&value,"title").trim().is_empty() || !["Sem resultado","Compra realizada","Negociação perdida"].contains(&outcome) ||
                            day(text(&value,"date")).is_none() {
                            return Err(field("record","O exemplo local é inválido."));
                        }
                        value["id"] = json!(remote);
                        value["contactId"] = json!(client);
                        for (source,key) in [("conversations","sourceId"),("opportunities","opportunityId")] {
                            let local = text(item,key);
                            let target = if local.is_empty() { "" } else {
                                let target = mapped(&ids,source,local).ok_or_else(|| field("record","Origem do exemplo indisponível."))?;
                                let kind = if source == "conversations" { "conversation" } else { "opportunity" };
                                if working.require(kind,target)?.relation != client { return Err(super::missing()); }
                                target
                            };
                            value[key] = json!(target);
                        }
                        working.put(kind,&remote,client,value)?;
                    }
                }
                Ok(remote)
            })();
            match result {
                Ok(key) if !key.is_empty() => { accepted+=1; ids.insert((collection.to_owned(),original),key); }
                Ok(_) => { conflicts+=1; issues.push(json!({"collection":collection,"localId":original,"reason":"Registro duplicado ou incompatível com os dados da conta."})); }
                Err(error) if error.is_unavailable() => return Err(error),
                Err(error) => { skipped+=1; issues.push(json!({"collection":collection,"localId":original,"reason":error.detail()})); }
            }
        }
        counts[collection] = json!({"accepted":accepted,"skipped":skipped,"conflicts":conflicts});
    }
    let report = json!({"counts":counts,"issues":issues,"completed":!preview});
    if !preview {
        let map: Vec<_> = ids.into_iter().map(|((collection,local),remote)| json!([collection,local,remote])).collect();
        working.put("legacy-map",&import_key,"",json!({"report":report,"ids":map,
            "payloadHash":super::records::digest(body["data"].to_string().as_bytes())}))?;
        *db = working;
    }
    Ok(Reply::ok(report))
}
