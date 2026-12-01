use axum::http::{HeaderMap, Method};
use serde_json::{json, Value};

use super::{analysis::{day, history, reply_day}, bad, conflict, field, imports, missing, text, unavailable, Params, Reply, Result};
use super::records::{choices, match_revision, merge_text, Records, CONTACT_FIELDS, OWNER_FIELDS, STORE_FIELDS};
use crate::auth::{crypto::random_id, validation::normalize_email};

pub const STAGES: &[&str] = &["Prospecção","Contato","Negociação","Proposta","Venda concluída","Venda perdida"];
pub const STATUSES: &[&str] = &["Ativo","Prospect","Inativo"];
pub const CHANNELS: &[&str] = &["WhatsApp","E-mail","Ligação","Reunião","Observação","Outro"];
pub const SIGNALS: &[&str] = &["Sem sinal explícito","Interesse inicial","Solicitou proposta","Discutiu condições"];
const OUTCOMES: &[&str] = &["Sem resultado","Compra realizada","Negociação perdida"];
pub const CONVERSATION_FIELDS: &[&str] = &["channel","date","time","message","reply","replyDate","replyTime","objections","interests","signal"];
const EXAMPLE_FIELDS: &[&str] = &["channel","date","time","message","reply","replyDate","replyTime","objections","interests","contactId","title","outcome","outcomeDate","notes","sourceId","opportunityId"];

pub fn closed(stage: &str) -> bool { STAGES[4..].contains(&stage) }

pub fn id() -> Result<String> {
    random_id::<16>().map_err(unavailable)
}

pub fn object(value: &Value, keys: &[&str]) -> Result<()> {
    if value.as_object().is_some_and(|map| map.keys().all(|key| keys.contains(&key.as_str()))) { Ok(()) }
    else { Err(field("record", "Verifique os campos do registro.")) }
}

pub fn require_day(value: &Value, key: &'static str, optional: bool) -> Result<()> {
    let input = text(value, key);
    if day(input).is_some() || optional && input.is_empty() { Ok(()) }
    else { Err(field(key, "Informe uma data válida.")) }
}

pub fn profile(id: &str, previous: Option<&Value>, input: &Value, inherited: bool) -> Result<Value> {
    object(input, &["contact","persona"])?;
    let mut result = previous.cloned().unwrap_or_else(|| {
        let mut contact = json!({"id":id});
        for key in CONTACT_FIELDS { contact[*key] = json!(""); }
        contact["status"] = json!("Prospect");
        json!({"contact":contact,"persona":null})
    });
    if let Some(contact) = input.get("contact") {
        let old_contact = result["contact"].clone();
        let target = &mut result["contact"];
        merge_text(target, contact, CONTACT_FIELDS)?;
        if text(target, "company").is_empty() { return Err(field("company", "Informe o nome da empresa.")); }
        if text(target, "name").is_empty() || (contact.get("name").is_none() && old_contact["name"] == old_contact["company"]) {
            target["name"] = target["company"].clone();
        }
        if text(target, "status").is_empty() { target["status"] = json!("Prospect"); }
        choices(target, "status", STATUSES, false)?;
        if contact.get("size").is_some() && !inherited { choices(target, "size", &["MEI","Micro","Pequeno","Médio","Grande"], true)?; }
        if contact.get("digitalPresence").is_some() && !inherited {
            choices(target, "digitalPresence", &["Sem presença digital","Redes sociais","Site próprio","Site e redes sociais","Outra"], true)?;
        }
        if contact.get("email").is_some() && !inherited {
            let email = text(target, "email");
            if !email.is_empty() && (email.len() > 254 || normalize_email(email).is_none()) {
                return Err(field("email", "Informe um e-mail válido."));
            }
        }
        if contact.get("phone").is_some() && !inherited {
            let phone = text(target, "phone").trim_start_matches('+');
            if !phone.is_empty() && (!phone.chars().all(|character| character.is_ascii_digit() || " ()-.".contains(character))
                || !(7..=15).contains(&phone.bytes().filter(u8::is_ascii_digit).count())) {
                return Err(field("phone", "Informe um telefone válido."));
            }
        }
        if contact.get("nextContact").is_some() { require_day(target, "nextContact", true)?; }
    } else if previous.is_none() { return Err(field("company", "Informe o nome da empresa.")); }
    if let Some(persona) = input.get("persona").filter(|value| !value.is_null()) {
        object(persona, &["store","owner"])?;
        let mut result_persona = result["persona"].as_object().map(|_| result["persona"].clone())
            .unwrap_or_else(|| json!({"id":id,"store":{},"owner":{}}));
        for (key, fields) in [("store", STORE_FIELDS), ("owner", OWNER_FIELDS)] {
            if let Some(group) = persona.get(key) { merge_text(&mut result_persona[key], group, fields)?; }
        }
        if !result["persona"].is_null() || ["store","owner"].iter().any(|key| {
            result_persona[*key].as_object().is_some_and(|map| map.values().any(|value| value.as_str().is_some_and(|s| !s.is_empty())))
        }) {
            result["persona"] = result_persona;
        }
    }
    Ok(result)
}

pub fn conversation(id: &str, client: &str, previous: Option<&Value>, input: &Value) -> Result<Value> {
    let mut result = previous.cloned().unwrap_or_else(|| json!({
        "id":id,"contactId":client,"channel":"WhatsApp","date":"","message":"","reply":"",
        "objections":"","interests":"","signal":SIGNALS[0],
    }));
    merge_text(&mut result, input, CONVERSATION_FIELDS)?;
    choices(&result, "channel", CHANNELS, false)?;
    choices(&result, "signal", SIGNALS, false)?;
    require_day(&result, "date", false)?;
    require_day(&result, "replyDate", true)?;
    for key in ["time","replyTime"] {
        let value = text(&result, key);
        if !value.is_empty() && !super::analysis::valid_time(value) { return Err(field(key, "Informe um horário válido.")); }
        if value.is_empty() { result.as_object_mut().unwrap().remove(key); }
    }
    if text(&result, "replyDate").is_empty() { result.as_object_mut().unwrap().remove("replyDate"); }
    if text(&result, "message").is_empty() && text(&result, "reply").is_empty() {
        return Err(field("message", "Registre uma mensagem ou resposta."));
    }
    if text(&result, "reply").is_empty() {
        let map = result.as_object_mut().unwrap();
        map.remove("replyDate");
        map.remove("replyTime");
    } else if !text(&result, "message").is_empty() && !text(&result, "replyDate").is_empty()
        && text(&result, "replyDate") < text(&result, "date") {
        return Err(field("replyDate", "A resposta deve estar no mesmo dia ou depois da mensagem."));
    }
    Ok(result)
}

pub fn marker_id(client: &str, date: &str) -> String { format!("{client}:{date}") }

pub fn put_conversation(db: &mut Records, record: Value) -> Result<(String, bool)> {
    let client = text(&record, "contactId");
    let id = text(&record, "id");
    let date = reply_day(&record);
    let marker = marker_id(client, date);
    let removed = !date.is_empty() && db.get("marker", &marker).is_some();
    if removed { db.remove("marker", &marker)?; }
    let revision = db.put("conversation", id, client, record.clone())?;
    Ok((revision, removed))
}

fn reminder(db: &mut Records, id: &str, date: &Value) -> Result<Reply> {
    let day = date.as_str().ok_or_else(|| field("nextContact", "Informe uma data válida."))?;
    let mut profile = db.require("client", id)?.value.clone();
    profile["contact"]["nextContact"] = json!(day);
    require_day(&profile["contact"], "nextContact", true)?;
    let revision = db.put("client", id, "", profile)?;
    Ok(Reply::ok(json!({"nextContact":day})).revision(&revision))
}

fn opportunity(db: &Records, id: &str, input: &Value, previous: Option<&Value>, today: &str) -> Result<Value> {
    let mut result = previous.cloned().unwrap_or_else(|| json!({
        "id":id,"contactId":"","title":"","stage":STAGES[0],"notes":"","changes":[],
    }));
    merge_text(&mut result, input, &["contactId","title","stage","notes"])?;
    db.require("client", text(&result, "contactId"))?;
    if text(&result, "title").is_empty() { return Err(field("title", "Informe o título da oportunidade.")); }
    choices(&result, "stage", STAGES, false)?;
    let reassigned = previous.is_some_and(|item| text(item, "contactId") != text(&result, "contactId"));
    if reassigned || previous.map(|item| text(item, "stage")) != Some(text(&result, "stage")) {
        let stage = result["stage"].clone();
        let changes = result["changes"].as_array_mut().ok_or_else(bad)?;
        if reassigned { changes.clear(); }
        let date = changes.last().map(|change| text(change, "date").max(today)).unwrap_or(today).to_owned();
        changes.push(json!({"stage":stage,"date":date}));
    }
    Ok(result)
}

pub fn example_draft(db: &Records, kind: &str, id: &str) -> Result<Value> {
    let source = &db.require(kind, id)?.value;
    let client = text(source, "contactId");
    let opportunity = kind == "opportunity";
    if opportunity && !closed(text(source,"stage")) { return Err(conflict("Encerre a oportunidade antes de capturar um exemplo.")); }
    let existing = db.list("example", None).into_iter().find(|entry| text(&entry.value, if opportunity {"opportunityId"} else {"sourceId"}) == id);
    let change = source["changes"].as_array().and_then(|changes| changes.last());
    let cutoff = change.map(|value| text(value, "date")).unwrap_or_default();
    let records: Vec<_> = history(db, client).into_iter().filter(|record| cutoff.is_empty() || text(&record.value, "date") <= cutoff).collect();
    let basis = if opportunity { records.first().map(|record| &record.value) } else { Some(source) };
    let mut draft = json!({"contactId":client,"title":"","outcome":OUTCOMES[0],"outcomeDate":"","notes":"","sourceId":"","opportunityId":""});
    for key in CONVERSATION_FIELDS.iter().filter(|key| **key != "signal") {
        let mut value = basis.map_or("", |record| text(record, key));
        if !cutoff.is_empty() && basis.is_some_and(|record| reply_day(record) > cutoff) && matches!(*key, "reply" | "replyDate" | "replyTime" | "objections" | "interests") {
            value = "";
        }
        draft[*key] = json!(value);
    }
    if opportunity {
        draft["title"] = source["title"].clone();
        draft["opportunityId"] = json!(id);
        draft["outcome"] = json!(if text(source,"stage") == STAGES[4] { OUTCOMES[1] } else { OUTCOMES[2] });
        draft["outcomeDate"] = json!(cutoff);
        if text(&draft,"date").is_empty() { draft["date"] = json!(cutoff); }
        if basis.is_none() {
            draft["channel"] = json!("Observação");
            draft["message"] = json!([text(source,"notes"), text(source,"title")].into_iter()
                .find(|value| !value.is_empty()).unwrap_or_default());
        }
    } else {
        draft["title"] = json!("Registro de conversa");
        draft["sourceId"] = json!(id);
    }
    Ok(json!({"existingId":existing.map(|entry| &entry.id),"draft":draft}))
}

fn snapshot(db: &Records, client: &str, opportunity: Option<&Value>, cutoff: &str, inclusive: bool) -> Result<Value> {
    let profile = &db.require("client", client)?.value;
    let contact = &profile["contact"];
    let mut company = json!({});
    let mut owner = json!({});
    for key in ["company","segment","products","audience","location","size","digitalPresence","difficulties"] { company[key] = json!(text(contact,key)); }
    for key in ["name","role","interests","goals","needs"] { owner[key] = json!(text(contact,key)); }
    let in_scope = |date: &str| date < cutoff || inclusive && date == cutoff;
    let history: Vec<_> = history(db,client).into_iter().filter_map(|entry| {
        if !in_scope(text(&entry.value, "date")) { return None; }
        let mut row = entry.value.clone();
        let map = row.as_object_mut()?;
        map.remove("id");
        map.remove("contactId");
        if !in_scope(reply_day(&entry.value)) {
            for key in ["reply","objections","interests","signal"] {
                map.insert(key.to_owned(), json!(if key == "signal" { SIGNALS[0] } else { "" }));
            }
            map.remove("replyDate");
            map.remove("replyTime");
        }
        (!text(&row,"message").is_empty() || !text(&row,"reply").is_empty()).then_some(row)
    }).collect();
    let negotiation: Vec<_> = opportunity.and_then(|item| item["changes"].as_array())
        .into_iter().flatten().filter(|item| !closed(text(item,"stage")) && in_scope(text(item,"date"))).collect();
    Ok(json!({"company":company,"owner":owner,"personas":{
        "store":profile["persona"].get("store").cloned().unwrap_or_else(|| json!({})),
        "owner":profile["persona"].get("owner").cloned().unwrap_or_else(|| json!({})),
    },"history":history,"negotiation":negotiation}))
}

fn example(db: &Records, id: &str, input: &Value, previous: Option<&Value>, today: &str) -> Result<Value> {
    let mut result = previous.cloned().unwrap_or_else(|| {
        let mut value = json!({"id":id});
        for key in EXAMPLE_FIELDS { value[*key] = json!(""); }
        value["outcome"] = json!(OUTCOMES[0]);
        value["channel"] = json!(CHANNELS[0]);
        value
    });
    merge_text(&mut result, input, EXAMPLE_FIELDS)?;
    if text(&result, "title").is_empty() { return Err(field("title", "Informe o título do exemplo.")); }
    choices(&result,"outcome",OUTCOMES,false)?;
    choices(&result,"channel",CHANNELS,false)?;
    require_day(&result,"date",false)?;
    require_day(&result,"replyDate",true)?;
    if text(&result,"outcome") == OUTCOMES[0] {
        result["outcomeDate"] = json!("");
    } else {
        require_day(&result,"outcomeDate",false)?;
    }
    if text(&result,"message").is_empty() && text(&result,"reply").is_empty() {
        return Err(field("message","Informe o texto da interação ou da resposta."));
    }
    if text(&result,"reply").is_empty() {
        result["replyDate"] = json!("");
        result["replyTime"] = json!("");
    }
    let sent = text(&result,"date");
    let received = reply_day(&result);
    let outcome = text(&result,"outcomeDate");
    if sent > today || received > today || !received.is_empty() && received < sent {
        return Err(field("replyDate","Informe uma data de resposta entre a data da mensagem e hoje."));
    }
    if !outcome.is_empty() && (outcome < sent.max(received) || outcome > today) {
        return Err(field("outcomeDate","Informe uma data de desfecho entre a última interação e hoje."));
    }
    let cutoff = [outcome, received, sent].into_iter().find(|value| !value.is_empty()).unwrap_or(sent).to_owned();
    let inclusive = outcome.is_empty();
    for key in ["time","replyTime"] {
        let time = text(&result,key);
        if !time.is_empty() && !super::analysis::valid_time(time) { return Err(field(key, "Informe um horário válido.")); }
    }
    if previous.is_some_and(|old| old["contactId"] != result["contactId"]) {
        for (kind, key) in [("conversation","sourceId"),("opportunity","opportunityId")] {
            if input.get(key).is_none() && db.get(kind,text(&result,key))
                .is_some_and(|entry| entry.relation != text(&result,"contactId")) {
                result[key] = json!("");
            }
        }
    }
    let context_changed = previous.is_none_or(|old| ["contactId","opportunityId","date","replyDate","outcomeDate"]
        .iter().any(|key| old[*key] != result[*key]));
    let client = text(&result,"contactId");
    let source_id = text(&result,"sourceId");
    let opportunity_id = text(&result,"opportunityId");
    if !client.is_empty() { db.require("client",client)?; }
    let mut opportunity = None;
    for (kind,key) in [("conversation",source_id),("opportunity",opportunity_id)] {
        if key.is_empty() { continue; }
        let source = db.require(kind,key)?;
        if source.relation != client { return Err(missing()); }
        let link = if kind == "conversation" { "sourceId" } else { "opportunityId" };
        if db.list("example",None).iter().any(|entry| entry.id != id && text(&entry.value,link) == key) {
            return Err(conflict("Já existe um exemplo para este registro."));
        }
        if kind == "opportunity" {
            if !closed(text(&source.value,"stage")) && context_changed {
                return Err(conflict("A oportunidade está em aberto."));
            }
            opportunity = Some(&source.value);
        }
    }
    if context_changed && !client.is_empty() {
        result["context"] = snapshot(db,client,opportunity,&cutoff,inclusive)?;
    }
    Ok(result)
}

fn delete(db: &mut Records, kind: &str, id: &str, headers: &HeaderMap) -> Result<Reply> {
    match_revision(headers, db.require(kind,id)?)?;
    let mut changes = Vec::new();
    for entry in db.list("example",None) {
        let mut value = entry.value.clone();
        if kind == "client" && entry.relation == id {
            if std::env::var("CRM_EXAMPLE_RETENTION").as_deref() != Ok("retain-detached") {
                return Err(conflict("A exclusão exige uma política aprovada de retenção dos exemplos associados."));
            }
            for key in ["contactId","sourceId","opportunityId"] { value[key] = json!(""); }
        } else if kind == "conversation" && text(&value,"sourceId") == id { value["sourceId"] = json!(""); }
        else if kind == "opportunity" && text(&value,"opportunityId") == id { value["opportunityId"] = json!(""); }
        if value != entry.value { changes.push((entry.id.clone(),value)); }
    }
    for (id,value) in changes { db.put("example",&id,text(&value,"contactId"),value.clone())?; }
    if kind == "client" {
        for child in ["conversation","marker","opportunity"] {
            let ids: Vec<_> = db.list(child,Some(id)).iter().map(|entry| entry.id.clone()).collect();
            for id in ids { db.remove(child,&id)?; }
        }
    }
    db.remove(kind,id)?;
    Ok(Reply::empty())
}

fn validate_conversation_calendar(value: &Value, today: &str, clock: &str) -> Result<()> {
    for (key, date, time) in [
        ("date", text(value, "date"), text(value, "time")),
        ("replyDate", reply_day(value), text(value, "replyTime")),
    ] {
        if date > today || (date == today && time > clock) {
            return Err(field(key, "A data e o horário não podem estar no futuro."));
        }
    }
    Ok(())
}

pub fn write(db: &mut Records, method: &Method, path: &[&str], params: &Params, headers: &HeaderMap, body: &Value, today: &str, clock: &str) -> Result<Reply> {
    match (method.as_str(), path) {
        ("POST", ["client-profiles"]) => {
            let id = id()?;
            let value = profile(&id,None,body,false)?;
            let revision = db.put("client",&id,"",value.clone())?;
            Ok(Reply::created(value).revision(&revision))
        }
        ("PATCH", ["client-profiles", id]) => {
            let entry = db.require("client",id)?;
            match_revision(headers,entry)?;
            let value = profile(id,Some(&entry.value),body,false)?;
            let revision = db.put("client",id,"",value.clone())?;
            Ok(Reply::ok(value).revision(&revision))
        }
        ("POST", ["clients", client,"conversations"]) => {
            db.require("client",client)?;
            object(body,&["record","nextContact"])?;
            let value = conversation(&id()?,client,None,&body["record"])?;
            validate_conversation_calendar(&value, today, clock)?;
            if let Some(date) = body.get("nextContact") { reminder(db,client,date)?; }
            let (revision,removed) = put_conversation(db,value.clone())?;
            let mut response = Reply::created(value).revision(&revision);
            response.removed = removed;
            Ok(response)
        }
        ("PATCH", ["conversations", id]) => {
            let entry = db.require("conversation",id)?;
            match_revision(headers,entry)?;
            let value = conversation(id,&entry.relation,Some(&entry.value),body)?;
            validate_conversation_calendar(&value, today, clock)?;
            let (revision,removed) = put_conversation(db,value.clone())?;
            let mut response = Reply::ok(value).revision(&revision);
            response.removed = removed;
            Ok(response)
        }
        ("PATCH", ["clients",client,"reminder"]) => {
            match_revision(headers,db.require("client",client)?)?;
            object(body,&["nextContact"])?;
            reminder(db,client,&body["nextContact"])
        }
        ("POST", ["clients",client,"no-reply-days"]) => {
            db.require("client",client)?;
            object(body,&["date"])?;
            require_day(body,"date",false)?;
            let date = text(body,"date");
            if date > today { return Err(field("date","A data não pode estar no futuro.")); }
            let id = marker_id(client,date);
            if db.get("marker",&id).is_some() { return Err(conflict("O dia já está marcado sem resposta.")); }
            if history(db,client).iter().any(|entry| reply_day(&entry.value) == date) {
                return Err(conflict("Já existe resposta registrada neste dia."));
            }
            let value = json!({"contactId":client,"date":date});
            let revision = db.put("marker",&id,client,value.clone())?;
            Ok(Reply::created(value).revision(&revision))
        }
        ("DELETE", ["clients",client,"no-reply-days",date]) => {
            db.require("client",client)?;
            let id = marker_id(client,date);
            match_revision(headers, db.require("marker",&id)?)?;
            db.remove("marker",&id)?;
            Ok(Reply::empty())
        }
        ("POST", ["opportunities"]) => {
            let id = id()?;
            let value = opportunity(db,&id,body,None,today)?;
            let revision = db.put("opportunity",&id,text(&value,"contactId"),value.clone())?;
            Ok(Reply::created(value).revision(&revision))
        }
        ("PATCH", ["opportunities",id]) => {
            let entry = db.require("opportunity",id)?;
            match_revision(headers,entry)?;
            let value = opportunity(db,id,body,Some(&entry.value),today)?;
            let reassigned = text(&value,"contactId") != entry.relation.as_str();
            let revision = if value == entry.value { entry.revision.clone() } else { db.put("opportunity",id,text(&value,"contactId"),value.clone())? };
            if reassigned {
                let examples: Vec<_> = db.list("example",None).into_iter()
                    .filter(|entry| text(&entry.value,"opportunityId") == *id)
                    .map(|entry| (entry.id.clone(),entry.relation.clone(),entry.value.clone())).collect();
                for (id,client,mut example) in examples {
                    example["opportunityId"] = json!("");
                    db.put("example",&id,&client,example)?;
                }
            }
            Ok(Reply::ok(value).revision(&revision))
        }
        ("POST", ["examples"]) => {
            let id = id()?;
            let value = example(db,&id,body,None,today)?;
            let revision = db.put("example",&id,text(&value,"contactId"),value.clone())?;
            Ok(Reply::created(value).revision(&revision))
        }
        ("PATCH", ["examples",id]) => {
            let entry = db.require("example",id)?;
            match_revision(headers,entry)?;
            let value = example(db,id,body,Some(&entry.value),today)?;
            let revision = db.put("example",id,text(&value,"contactId"),value.clone())?;
            Ok(Reply::ok(value).revision(&revision))
        }
        ("DELETE", ["clients",id]) => delete(db,"client",id,headers),
        ("DELETE", ["conversations",id]) => delete(db,"conversation",id,headers),
        ("DELETE", ["opportunities",id]) => delete(db,"opportunity",id,headers),
        ("DELETE", ["examples",id]) => delete(db,"example",id,headers),
        ("POST", ["clients","imports"]) => imports::csv(db,None,params,body,today,clock),
        ("POST", ["clients",client,"conversation-imports"]) => imports::csv(db,Some(client),params,body,today,clock),
        ("POST", ["legacy-imports"]) => imports::legacy(db,params,body,today),
        ("POST", ["clients",client,"message-evaluations"]) => {
            object(body,&["message"])?;
            let message = text(body,"message").trim();
            if !message.chars().any(char::is_alphabetic) || message.chars().count() > 4_000 {
                return Err(field("message","Escreva uma mensagem de até 4.000 caracteres."));
            }
            Ok(Reply::ok(super::analysis::evaluate(db,db.require("client",client)?,message,today,clock)))
        }
        _ => Err(bad()),
    }
}
