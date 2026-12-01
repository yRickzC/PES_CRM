use std::collections::{BTreeSet, HashSet};

use chrono::{Datelike, Duration, Months};
use serde_json::{json, Value};

use super::{analysis::{self, searchable}, bad, commands::{closed, example_draft, STAGES, STATUSES}, field,
    identity, records::{Entry, Records}, text, Params, Reply, Result};

const SEARCH_FIELDS: &[&str] = &["name","company","role","segment","email","phone","location",
    "products","audience","digitalPresence","interests","goals","needs","difficulties"];
const BANDS: &[&str] = &["Alto","Moderado","Baixo"];

fn param<'a>(params: &'a Params, key: &str) -> &'a str {
    params.get(key).map(String::as_str).unwrap_or_default()
}

fn contains(value: &Value, keys: &[&str], q: &str) -> bool {
    q.is_empty() || keys.iter().any(|key| searchable(text(value,key)).contains(q))
}

fn page(items: Vec<Value>, params: &Params) -> Result<Value> {
    let number = |key, default| params.get(key).map_or(Ok(default), |v| v.parse::<usize>().map_err(|_| bad()));
    let page = number("page",1)?;
    let size = number("pageSize",25)?;
    if page == 0 || !(1..=100).contains(&size) { return Err(bad()); }
    let start = (page-1).checked_mul(size).ok_or_else(bad)?;
    let total = items.len();
    Ok(json!({"items":items.into_iter().skip(start).take(size).collect::<Vec<_>>(),
        "page":page,"pageSize":size,"total":total}))
}

fn slice(items: Vec<Value>, params: &Params) -> Result<Value> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let start = match params.get("cursor") {
        None => 0,
        Some(cursor) => {
            let decoded = URL_SAFE_NO_PAD.decode(cursor).map_err(|_| bad())?;
            std::str::from_utf8(&decoded).map_err(|_| bad())?.parse::<usize>().map_err(|_| bad())?
        }
    };
    let end = start.saturating_add(50);
    let next = (end < items.len()).then(|| URL_SAFE_NO_PAD.encode(end.to_string()));
    Ok(json!({"items":items.into_iter().skip(start).take(50).collect::<Vec<_>>(),"nextCursor":next}))
}

fn name_order(a: &Value, b: &Value) -> std::cmp::Ordering {
    searchable(text(a,"name")).cmp(&searchable(text(b,"name")))
        .then_with(|| text(a,"name").cmp(text(b,"name")))
        .then_with(|| text(a,"id").cmp(text(b,"id")))
}

fn client_list(db: &Records, params: &Params, today: &str) -> Result<Value> {
    let q = searchable(param(params,"q"));
    let status = param(params,"status");
    let segment = param(params,"segment");
    let pending = match params.get("pending").map(String::as_str) {
        None | Some("false") => false,
        Some("true") => true,
        _ => return Err(bad()),
    };
    if !status.is_empty() && !STATUSES.contains(&status) { return Err(bad()); }
    let mut result = Vec::new();
    for client in db.list("client",None) {
        let contact = &client.value["contact"];
        if (!status.is_empty() && status != text(contact,"status")) ||
            (!segment.is_empty() && segment != text(contact,"segment")) ||
            !contains(contact,SEARCH_FIELDS,&q) { continue; }
        let mut item = identity(contact);
        item["segment"] = contact["segment"].clone();
        item["status"] = contact["status"].clone();
        if pending {
            item["pending"] = analysis::estimate(db,client,today,None)["pending"].clone();
            if text(&item,"pending").is_empty() { continue; }
        }
        result.push(item);
    }
    page(result,params)
}

fn facets(db: &Records) -> Value {
    let entries = db.list("client",None);
    let distinct = |key| {
        let found: BTreeSet<_> = entries.iter().map(|v| text(&v.value["contact"],key))
            .filter(|v| !v.is_empty()).collect();
        let mut result: Vec<_> = found.into_iter().collect();
        result.sort_by_key(|value| searchable(value));
        result
    };
    json!({"segments":distinct("segment"),"statuses":distinct("status")})
}

fn resolve(db: &Records, params: &Params) -> Result<Value> {
    let keys = match param(params,"scope") {
        "" | "all" => SEARCH_FIELDS,
        "identity" => &["name","company"],
        _ => return Err(bad()),
    };
    let q = searchable(param(params,"q"));
    if q.is_empty() { return Ok(json!({"items":[],"total":0})); }
    let mut exact = Vec::new();
    let mut partial = Vec::new();
    for client in db.list("client",None) {
        let contact = &client.value["contact"];
        if ["name","company"].iter().any(|key| searchable(text(contact,key)) == q) {
            exact.push(identity(contact));
        } else if contains(contact, keys, &q) { partial.push(identity(contact)); }
    }
    let items = if exact.is_empty() { partial } else { exact };
    Ok(json!({"total":items.len(),"items":items}))
}

fn inbox(db: &Records, params: &Params) -> Result<Value> {
    let q = searchable(param(params,"q"));
    let mut items = Vec::new();
    for client in db.list("client",None) {
        let contact = &client.value["contact"];
        if !contains(contact,&["name","company"],&q) { continue; }
        let recent = analysis::events(db,&client.id).pop().map(|event| {
            let preview = if text(&event,"kind") == "no-reply" { "Sem resposta".to_owned() }
                else { text(&event,"text").split_whitespace().collect::<Vec<_>>().join(" ") };
            let trimmed: String = preview.chars().take(100).collect();
            json!({"kind":event["kind"],"date":event["date"],"time":event["time"],"preview":trimmed})
        });
        items.push(json!({"client":identity(contact),"lastEvent":recent}));
    }
    items.sort_by(|a,b| text(&b["lastEvent"],"date").cmp(text(&a["lastEvent"],"date"))
        .then_with(|| {
            let time = |v: &Value| if text(v,"time").is_empty() { "24:00".to_owned() } else { text(v,"time").to_owned() };
            time(&b["lastEvent"]).cmp(&time(&a["lastEvent"]))
        }).then_with(|| name_order(&a["client"],&b["client"])));
    slice(items,params)
}

fn events(db: &Records, id: &str, params: &Params, today: &str) -> Result<Value> {
    db.require("client",id)?;
    let mut events = analysis::events(db,id);
    let waiting = analysis::days_without_reply(&events,today);
    if let Some(date) = params.get("date") {
        analysis::day(date).ok_or_else(bad)?;
        events.retain(|event| text(event,"date") == date);
    }
    if let Some(kinds) = params.get("kinds") {
        let kinds: HashSet<_> = kinds.split(',').collect();
        if kinds.iter().any(|kind| !["sent","received","note","no-reply"].contains(kind)) { return Err(bad()); }
        events.retain(|event| kinds.contains(text(event,"kind")));
    }
    match param(params,"order") {
        "" | "asc" => {},
        "desc" => events.reverse(),
        _ => return Err(bad()),
    }
    let mut response = slice(events,params)?;
    response["daysWithoutReply"] = json!(waiting);
    Ok(response)
}

fn opportunities(db: &Records, params: &Params, today: &str) -> Result<Value> {
    let q = searchable(param(params,"q"));
    let contact = param(params,"contactId");
    let stage = param(params,"stage");
    let include = param(params,"include");
    if (!stage.is_empty() && !STAGES.contains(&stage)) || !matches!(include,"" | "estimate") { return Err(bad()); }
    if !contact.is_empty() { db.require("client",contact)?; }
    let mut counts = json!({});
    for key in STAGES { counts[*key] = json!(0); }
    let mut items = Vec::new();
    for entry in db.list("opportunity",None) {
        let mut item = entry.value.clone();
        let record_stage = text(&entry.value,"stage");
        if (!contact.is_empty() && entry.relation != contact) || (!stage.is_empty() && record_stage != stage) { continue; }
        let client = db.require("client",&entry.relation)?;
        if !contains(&client.value["contact"], SEARCH_FIELDS, &q) && !contains(&item,&["title","notes"],&q) { continue; }
        item["client"] = identity(&client.value["contact"]);
        item["revision"] = json!(format!("\"{}\"",entry.revision));
        if include == "estimate" {
            item["estimate"] = if closed(record_stage) { Value::Null }
                else { analysis::estimate(db,client,today,Some(&entry.value)) };
        }
        counts[record_stage] = json!(counts[record_stage].as_u64().unwrap_or(0)+1);
        items.push(item);
    }
    let mut response = slice(items,params)?;
    response["counts"] = counts;
    Ok(response)
}

fn rank<'a>(db: &Records, clients: impl IntoIterator<Item = &'a Entry>, today: &str) -> Vec<Value> {
    let mut items: Vec<_> = clients.into_iter().map(|client| analysis::estimate(db,client,today,None)).collect();
    items.sort_by(|a,b| b["score"].as_i64().cmp(&a["score"].as_i64())
        .then_with(|| name_order(&a["client"],&b["client"])));
    items
}

fn eligible(db: &Records, client: &Entry) -> bool {
    if text(&client.value["contact"],"status") == "Inativo" { return false; }
    let opportunities = db.list("opportunity",Some(&client.id));
    opportunities.is_empty() || opportunities.iter().any(|entry| !closed(text(&entry.value,"stage")))
}

fn dashboard(db: &Records, params: &Params, today: &str) -> Result<Value> {
    let current = analysis::day(today).ok_or_else(bad)?;
    let first_month = current.with_day(1).ok_or_else(bad)?;
    let (keys,width) = match param(params,"period") {
        "" | "day" => ((0..7).rev().map(|offset| (current-Duration::days(offset)).to_string()).collect::<Vec<_>>(),10),
        "month" => ((0..6).rev().map(|offset| (first_month-Months::new(offset)).format("%Y-%m").to_string()).collect(),7),
        _ => return Err(bad()),
    };
    let mut buckets: Vec<_> = keys.iter().map(|key| json!({"key":key,"won":0,"lost":0})).collect();
    let mut won = 0u64;
    let mut lost = 0u64;
    for item in db.list("opportunity",None) {
        let key = match text(&item.value,"stage") {
            "Venda concluída" => { won += 1; "won" },
            "Venda perdida" => { lost += 1; "lost" },
            _ => continue,
        };
        let Some(change) = item.value["changes"].as_array().and_then(|items| items.last()) else { continue; };
        let date = text(change,"date");
        if date > today { continue; }
        if let Some(index) = keys.iter().position(|key| date.get(..width) == Some(key.as_str())) {
            buckets[index][key] = json!(buckets[index][key].as_u64().unwrap_or(0)+1);
        }
    }
    let clients = db.list("client",None);
    let active = clients.iter().filter(|c| text(&c.value["contact"],"status") != "Inativo").count();
    let eligible: Vec<_> = clients.iter().copied().filter(|c| eligible(db,c)).collect();
    let talking = eligible.iter().filter(|c| db.list("conversation",Some(&c.id)).iter().any(|entry| {
        text(&entry.value,"channel") != "Observação" &&
            (!text(&entry.value,"message").is_empty() || !text(&entry.value,"reply").is_empty())
    })).count();
    let scores = rank(db,eligible.iter().copied(),today);
    let groups: Vec<_> = BANDS.iter().map(|name| {
        let count = scores.iter().filter(|v| analysis::band(v["score"].as_i64().unwrap_or(0)) == *name).count();
        let percent = if scores.is_empty() { 0 } else { (100 * count + scores.len()/2)/scores.len() };
        json!({"band":name,"count":count,"percent":percent})
    }).collect();
    Ok(json!({"total":clients.len(),"active":active,"eligible":eligible.len(),
        "talking":talking,"won":won,"lost":lost,"buckets":buckets,"groups":groups}))
}

pub fn read(db: &Records, parts: &[&str], params: &Params, today: &str) -> Result<Reply> {
    let value = match parts {
        ["client-profiles",id] => return single(db,"client",id),
        ["conversations",id] => return single(db,"conversation",id),
        ["opportunities",id] => return single(db,"opportunity",id),
        ["examples",id] => return single(db,"example",id),
        ["conversations",id,"example-draft"] => example_draft(db,"conversation",id)?,
        ["opportunities",id,"example-draft"] => example_draft(db,"opportunity",id)?,
        ["clients"] => client_list(db,params,today)?,
        ["clients","facets"] => facets(db),
        ["clients","resolve"] => resolve(db,params)?,
        ["inbox"] => inbox(db,params)?,
        ["clients",id,"events"] => events(db,id,params,today)?,
        ["clients",id,"conversations"] => {
            db.require("client",id)?;
            page(analysis::history(db,id).into_iter().map(|entry| entry.value.clone()).collect(),params)?
        }
        ["opportunities"] => opportunities(db,params,today)?,
        ["clients",id,"estimate"] => {
            let client = db.require("client",id)?;
            let opportunity = params.get("opportunityId").map(|id| db.require("opportunity",id)).transpose()?;
            if opportunity.is_some_and(|entry| entry.relation != client.id) {
                return Err(field("opportunityId","A oportunidade precisa pertencer ao cliente."));
            }
            analysis::estimate(db,client,today,opportunity.map(|entry| &entry.value))
        }
        ["clients",id,"persona-insights"] => analysis::persona_insights(db,db.require("client",id)?),
        ["estimates"] => slice(rank(db,db.list("client",None),today),params)?,
        ["dashboard"] => dashboard(db,params,today)?,
        ["dashboard","clients"] => {
            let band = param(params,"band");
            if !BANDS.contains(&band) { return Err(bad()); }
            let ranked = rank(db,db.list("client",None).into_iter().filter(|c| eligible(db,c)),today);
            let items = ranked.into_iter().filter(|v| analysis::band(v["score"].as_i64().unwrap_or(0)) == band)
                .map(|v| json!({"client":v["client"],"score":v["score"],"action":v["actions"][0],
                    "lastMessageDate":text(&v,"lastMessageDate")})).collect();
            slice(items,params)?
        }
        ["search"] => {
            let q = searchable(param(params,"q"));
            if params.keys().any(|key| key != "q") { return Err(bad()); }
            if q.is_empty() { return Ok(Reply::ok(json!({"clients":[],"examples":[]}))); }
            let clients: Vec<_> = db.list("client",None).into_iter().map(|entry| &entry.value["contact"])
                .filter(|v| contains(v,SEARCH_FIELDS,&q)).take(7).map(identity).collect();
            let examples: Vec<_> = db.list("example",None).into_iter().map(|entry| &entry.value)
                .filter(|v| contains(v,&["title"],&q)).take(4)
                .map(|v| json!({"id":v["id"],"title":v["title"],"outcome":v["outcome"]})).collect();
            json!({"clients":clients,"examples":examples})
        }
        _ => return Err(bad()),
    };
    Ok(Reply::ok(value))
}

fn single(db: &Records, kind: &str, id: &str) -> Result<Reply> {
    let entry = db.require(kind,id)?;
    Ok(Reply::ok(entry.value.clone()).revision(&entry.revision))
}
