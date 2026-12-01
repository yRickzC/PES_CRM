use std::{collections::HashSet, sync::LazyLock};

use axum::http::HeaderMap;
use chrono::{Duration, NaiveDate, NaiveTime, Utc};
use icu_normalizer::DecomposingNormalizer;
use icu_properties::{props::Diacritic, CodePointSetData};
use jiff_core::{tz::tzif::TimeZone, Timestamp};
use regex::Regex;
use serde_json::{json, Value};

use crate::message_model::candidate_model;

use super::{bad, identity, text, unavailable, Result};
use super::{commands::{closed, SIGNALS}, records::{Entry, Records}};

pub fn calendar(headers: &HeaderMap) -> Result<(String, String)> {
    let name = headers.get("x-time-zone").map(|value| value.to_str().map_err(|_| bad()))
        .transpose()?.unwrap_or("America/Sao_Paulo");
    let (_, bytes) = jiff_tzdb::get(name).ok_or_else(bad)?;
    let zone = TimeZone::parse(bytes).map_err(unavailable)?;
    let stamp = Timestamp::from_second(Utc::now().timestamp()).map_err(unavailable)?;
    let local = stamp.to_datetime(zone.to_offset(stamp));
    let date = local.date();
    let time = local.time();
    Ok((
        format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day()),
        format!("{:02}:{:02}:{:02}", time.hour(), time.minute(), time.second()),
    ))
}

pub fn day(value: &str) -> Option<NaiveDate> {
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d").ok()?;
    (value.len() == 10 && !value.starts_with("0000") && date.to_string() == value).then_some(date)
}

pub fn valid_time(value: &str) -> bool {
    let format = match value.len() { 5 => "%H:%M", 8 => "%H:%M:%S", _ => return false };
    NaiveTime::parse_from_str(value, format).is_ok_and(|time| time.format(format).to_string() == value)
}

pub fn searchable(value: &str) -> String {
    let marks = CodePointSetData::new::<Diacritic>();
    DecomposingNormalizer::new_nfd().normalize_iter(value.trim().chars())
        .filter(|&character| !marks.contains(character)).flat_map(char::to_lowercase).collect()
}

pub fn reply_day(record: &Value) -> &str {
    if text(record, "reply").is_empty() { return ""; }
    first([text(record, "replyDate"), text(record, "date")])
}

fn first<'a>(values: impl IntoIterator<Item = &'a str>) -> &'a str {
    values.into_iter().find(|item| !item.is_empty()).unwrap_or("")
}

fn interaction(record: &Value) -> (&str, &str) {
    let reply = reply_day(record);
    if reply.is_empty() {
        (text(record, "date"), text(record, "time"))
    } else { (reply, text(record, "replyTime")) }
}

pub fn history<'a>(db: &'a Records, client: &str) -> Vec<&'a Entry> {
    let mut entries = db.list("conversation", Some(client));
    entries.sort_by(|a, b| {
        let (a_date, a_time) = interaction(&a.value);
        let (b_date, b_time) = interaction(&b.value);
        b_date.cmp(a_date).then_with(|| first([b_time,"24:00"]).cmp(first([a_time,"24:00"])))
    });
    entries
}

pub fn events(db: &Records, client: &str) -> Vec<Value> {
    let mut events = Vec::new();
    for entry in db.list("conversation", Some(client)).into_iter().rev() {
        let record = &entry.value;
        let has_reply = !text(record,"reply").is_empty();
        let message = text(record,"message");
        let details = json!({"objections":record["objections"],"interests":record["interests"],"signal":record["signal"]});
        if !message.is_empty() || !has_reply {
            let kind = if message.is_empty() || text(record,"channel") == "Observação" { "note" } else { "sent" };
            let mut event = json!({"kind":kind,"date":record["date"],"time":text(record,"time"),"text":message,
                "recordId":entry.id,"channel":record["channel"]});
            if !has_reply { event["details"] = details.clone(); }
            events.push(event);
        }
        if has_reply {
            events.push(json!({"kind":"received","date":reply_day(record),"time":text(record,"replyTime"),
                "text":record["reply"],"recordId":entry.id,"channel":record["channel"],"details":details}));
        }
    }
    events.extend(db.list("marker", Some(client)).into_iter().map(|entry| json!({
        "kind":"no-reply","date":entry.value["date"],"time":"","revision":format!("\"{}\"",entry.revision)
    })));
    events.sort_by(|a,b| text(a,"date").cmp(text(b,"date"))
        .then_with(|| first([text(a,"time"),"24:00"]).cmp(first([text(b,"time"),"24:00"]))));
    events
}

pub fn days_without_reply(events: &[Value], today: &str) -> Option<i64> {
    let last = events.iter().rposition(|event| text(event,"date") <= today && text(event,"kind") == "received");
    let prior = last.map(|index| &events[index]);
    let pending = events.iter().skip(last.map_or(0, |i| i + 1)).find(|event| {
        let date = text(event,"date");
        let kind = text(event,"kind");
        date <= today && matches!(kind, "sent" | "no-reply") && prior.map_or(true, |reply| {
            date > text(reply,"date") || (kind == "sent" && !text(event,"time").is_empty() && !text(reply,"time").is_empty())
        })
    })?;
    Some((day(today)? - day(text(pending,"date"))?).num_days())
}

fn themes<'a>(history: impl IntoIterator<Item = &'a Entry>, key: &str) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    history.into_iter().map(|entry| text(&entry.value,key))
        .filter(|theme| !theme.is_empty() && seen.insert(*theme)).collect()
}

pub fn persona_insights(db: &Records, client: &Entry) -> Value {
    let contact = &client.value["contact"];
    let persona = &client.value["persona"];
    let history = history(db, &client.id);
    let improvement = first([text(&persona["store"],"improvements"),text(contact,"difficulties"),text(&persona["store"],"needs")]);
    let audience = first([text(contact,"audience"),text(&persona["store"],"audience")]);
    let motive = first([text(contact,"goals"),text(&persona["owner"],"motivations"),text(&persona["owner"],"priorities"),
        text(&persona["owner"],"goals"), first(themes(history.iter().copied(),"interests"))]);
    let concern = first([text(&persona["owner"],"objections"),first(themes(history,"objections"))]);
    let hints = |pairs: &[(&str,&str)]| pairs.iter().filter(|(_,evidence)| !evidence.is_empty())
        .map(|(text,evidence)| json!({"text":text,"evidence":evidence})).collect::<Vec<_>>();
    json!({
        "store":hints(&[("Um piloto com escopo reduzido pode ajudar a avaliar essa necessidade.",improvement),
            ("Casos de empresas que atendem um público semelhante podem tornar a proposta mais concreta.",audience)]),
        "owner":hints(&[("Esse objetivo pode ser um critério de decisão. Vale confirmar como o cliente mede o resultado.",motive),
            ("Essa objeção pode condicionar a compra. Vale confirmar quais alternativas seriam aceitáveis.",concern)])
    })
}

static REPLY_SIGNALS: LazyLock<Vec<(&'static str,i32,Regex)>> = LazyLock::new(|| [
    ("Recusa ou adiamento na resposta",-22,r"\b(nao (temos|tenho) interesse|nao (vamos|quero|queremos|posso|podemos) (seguir|avancar|contratar|fechar)|deixar para (depois|mais tarde|o proximo)|projeto (foi |esta )?(suspenso|congelado))\b"),
    ("Restrição na resposta",-12,r"\b(sem orcamento|fora do orcamento|nao (temos|tenho) orcamento|nao (foi aprovad[ao]|podemos aprovar|cabe no orcamento)|muito car[oa]|preco (esta|ficou) alto|acima do (limite|orcamento))\b"),
    ("Avanço indicado na resposta",24,r"\b((vamos|podemos) (seguir|avancar|fechar)|(?:foi|esta) aprovad[ao]|(?:pode (?:me )?enviar|envie|mande) (?:a |uma )?proposta)\b"),
    ("Interesse indicado na resposta",12,r"\b((tenho|temos) interesse|podemos (agendar|marcar)|quero (saber|conhecer|testar|incluir)|gostaria de (conhecer|entender|agendar))\b"),
].into_iter().map(|(label,points,pattern)| (label,points,Regex::new(pattern).unwrap())).collect());
static NEGATION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(nao|nunca|talvez)\b").unwrap());

fn reply_signal<'a>(replies: &[&'a Value]) -> Option<(&'static str,i32,&'a Value)> {
    for &reply in replies {
        let content = searchable(text(reply,"text")).split_whitespace().collect::<Vec<_>>().join(" ");
        for (label,points,pattern) in REPLY_SIGNALS.iter() {
            let matched = if *points < 0 { pattern.is_match(&content) } else {
                content.split(['.','!','?',';']).any(|sentence| !NEGATION.is_match(sentence) && pattern.is_match(sentence))
            };
            if matched { return Some((label,*points,reply)); }
        }
    }
    None
}

fn cutoff(today: &str) -> String {
    (day(today).expect("server date") - Duration::days(30)).to_string()
}

pub fn band(score: i64) -> &'static str {
    if score >= 70 { "Alto" } else if score >= 45 { "Moderado" } else { "Baixo" }
}

pub fn estimate(db: &Records, client: &Entry, today: &str, opportunity: Option<&Value>) -> Value {
    let contact = &client.value["contact"];
    let events = events(db, &client.id);
    let cutoff = cutoff(today);
    let exchanges: Vec<_> = events.iter().filter(|event| text(event,"date") <= today
        && matches!(text(event,"kind"),"sent" | "received")).collect();
    let recent: Vec<_> = exchanges.iter().copied().filter(|event| text(event,"date") >= cutoff.as_str()).collect();
    let recent_count = recent.iter().map(|event|text(event,"recordId")).collect::<HashSet<_>>().len();
    let latest = exchanges.last().copied();
    let marker = events.iter().rfind(|event| text(event,"kind") == "no-reply" && text(event,"date") >= cutoff.as_str() && text(event,"date") <= today);
    let evidence: Vec<_> = history(db,&client.id).into_iter().filter(|entry| {
        let date = interaction(&entry.value).0;
        date >= cutoff.as_str() && date <= today
    }).collect();
    let responses: Vec<_> = recent.iter().rev().copied().filter(|event|text(event,"kind") == "received").collect();
    let signal = reply_signal(&responses);
    let reply_points = signal.map_or(0, |(_,points,_)| points);
    let intent = SIGNALS.iter().rposition(|signal| evidence.iter().any(|entry|text(&entry.value,"signal") == *signal)).unwrap_or(0);
    let recorded_intent = [0,12,28,38][intent];
    let inferred = reply_points > recorded_intent;
    let observed = if reply_points < 0 { 0 } else { reply_points.max(recorded_intent) };
    let interests = themes(evidence.iter().copied(),"interests");
    let objections = themes(evidence,"objections");
    let days = days_without_reply(&events,today);
    let awaiting = days.is_some_and(|days| days >= 3 || marker.is_some_and(|event| {
        text(event,"date") > responses.first().map_or("", |value| text(value,"date"))
    }));
    let next = text(contact,"nextContact");
    let scheduled = !next.is_empty() && next <= today;
    let deals: Vec<_> = if let Some(value) = opportunity { vec![value] } else {
        db.list("opportunity",Some(&client.id)).into_iter().map(|entry|&entry.value)
            .filter(|value|!closed(text(value,"stage"))).collect()
    };
    let deal_points = if deals.iter().any(|value| text(value,"stage") == "Proposta") { 8 }
        else if deals.iter().any(|value| text(value,"stage") == "Negociação") { 4 } else { 0 };
    let coverage = ["store","owner"].into_iter().filter(|key|client.value["persona"][*key].as_object()
        .is_some_and(|map|map.values().any(|value|value.as_str().is_some_and(|s|!s.is_empty())))).count();
    let replies = responses.len();
    let confidence = if recent_count >= 3 && replies >= 2 && coverage == 2 { "Alta" }
        else if recent_count >= 1 && (replies > 0 || coverage == 2) { "Moderada" } else { "Baixa" };
    let stale = latest.is_some_and(|value|text(value,"date") < cutoff.as_str());
    let waiting = match days {
        Some(0) => "Resposta pendente desde hoje".to_owned(),
        Some(1) => "Sem resposta há 1 dia".to_owned(),
        Some(days) => format!("Sem resposta há {days} dias"),
        None => String::new(),
    };
    let factors: Vec<_> = [
        ("Estimativa inicial",20),("Conversa nos últimos 30 dias",if recent_count > 0 {8} else {0}),
        ("Respostas recentes",10 * replies.min(2) as i32),
        (if inferred { signal.map_or(SIGNALS[intent], |(label,_,_)|label) } else { SIGNALS[intent] },observed),
        ("Interesses registrados",if interests.is_empty(){0}else{10}),
        (if opportunity.is_some() {"Etapa desta oportunidade"}else{"Etapa das oportunidades abertas"},deal_points),
        (signal.filter(|(_,points,_)|*points < 0).map_or("Objeções registradas",|(label,_,_)|label),reply_points.min(-8 * objections.len().min(2) as i32)),
        (waiting.as_str(),if awaiting {-8}else{0}),
        ("Última conversa há mais de 30 dias",if stale {-8}else{0}),
    ].into_iter().filter(|(_,points)|*points != 0).collect();
    let total: i32 = factors.iter().map(|(_,points)|points).sum();
    let mut positives = Vec::new();
    if observed > 0 && !inferred { positives.push(SIGNALS[intent].to_owned()); }
    if let Some((label,points,_)) = signal { if points > 0 { positives.push(label.to_owned()); } }
    if replies > 0 { positives.push(if replies == 1 { "Uma resposta recente".into() } else { format!("{replies} respostas recentes") }); }
    positives.extend(interests.iter().map(|value|(*value).to_owned()));
    let mut negatives: Vec<_> = objections.iter().map(|value|(*value).to_owned()).collect();
    if let Some((label,points,_)) = signal { if points < 0 { negatives.push(label.to_owned()); } }
    if awaiting { negatives.push(format!("{waiting}.")); }
    if stale { negatives.push("Última conversa registrada há mais de 30 dias.".into()); }
    if latest.is_none() { negatives.push("Histórico ainda sem mensagens trocadas.".into()); }
    let inactive = text(contact,"status") == "Inativo";
    let pending = if inactive { String::new() } else if scheduled {
        format!("Retorno previsto para {}",day(next).map_or(next.to_owned(),|date|date.format("%d/%m/%Y").to_string()))
    } else if !next.is_empty() { String::new() } else if awaiting { "Mensagem aguardando resposta".into() }
    else if latest.is_none() { "Primeiro contato pendente".into() } else { String::new() };
    let mut actions = Vec::new();
    if inactive { actions.push("Revise o motivo da inatividade antes de retomar a prospecção.".to_owned()); }
    else {
        if reply_points == -22 { actions.push("Respeite a decisão do cliente e confirme se faz sentido retomar em outro momento.".into()); }
        else if !objections.is_empty() || reply_points < 0 { actions.push("Confirme a objeção com o cliente e avalie uma alternativa.".into()); }
        if scheduled || awaiting {
            actions.push(latest.map_or_else(||"Confirme o canal usado no último contato antes de registrar um acompanhamento.".into(),
                |value|format!("Faça um acompanhamento pelo canal registrado na última conversa: {}.",text(value,"channel"))));
        }
        if latest.is_none() && actions.is_empty() { actions.push("Faça o primeiro contato para confirmar as necessidades da empresa.".into()); }
        if observed >= 24 { actions.push("Alinhe escopo, critérios de decisão e prazo com o cliente.".into()); }
        if latest.is_some() && actions.is_empty() { actions.push("Valide o interesse e combine uma data para o próximo contato.".into()); }
    }
    let has_history = recent_count > 0 || marker.is_some();
    let status = if !has_history { if latest.is_some() { "Histórico desatualizado" } else { "Sem histórico" } }
        else if reply_points == -22 { "Recusa ou adiamento" }
        else if !objections.is_empty() || reply_points < 0 { "Objeção em aberto" }
        else if !waiting.is_empty() { &waiting } else if observed >= 24 { "Avanço na negociação" }
        else if observed > 0 || !interests.is_empty() { "Interesse identificado" }
        else if replies > 0 { "Em conversa" } else { "Aguardando resposta" };
    let mut result = json!({"client":identity(contact),"score":total.clamp(0,99),"total":total,
        "factors":factors.into_iter().map(|(label,points)|json!({"label":label,"points":points})).collect::<Vec<_>>(),
        "positives":positives,"negatives":negatives,"actions":actions,"pending":pending,"confidence":confidence,
        "basis":format!("{recent_count} registro(s) e {replies} resposta(s) nos últimos 30 dias · {coverage} de 2 personas preenchidas"),
        "status":status,"hasRecentHistory":has_history,"method":"heuristic-v1"});
    if let Some(value) = latest { result["lastMessageDate"] = value["date"].clone(); }
    if let Some(value) = signal.map(|(_,_,event)|event).or(responses.first().copied()) {
        result["reviewedReply"] = json!({"text":value["text"],"date":value["date"]});
    }
    result
}

static WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[a-z0-9]+").unwrap());
const COMMON: &str = "agora ainda alguma assim com como essa esse esta este fazer mais mesmo muito nosso nossa onde para pela pelo pode podemos porque qual quando queria sobre tambem temos teria tudo uma vamos voce voces";

fn words(value: &str) -> impl Iterator<Item = &str> {
    WORDS.find_iter(value).map(|word|word.as_str())
        .filter(|word|word.len() >= 4 && !COMMON.split_ascii_whitespace().any(|common|common == *word))
}

pub fn evaluate(db: &Records, client: &Entry, message: &str, today: &str, clock: &str) -> Value {
    let message_text = searchable(message);
    let typed: HashSet<_> = words(&message_text).collect();
    let contact = &client.value["contact"];
    let persona = &client.value["persona"];
    let history = history(db, &client.id);
    let objections = [text(&persona["owner"],"objections")].into_iter()
        .chain(themes(history.iter().copied(),"objections")).filter(|s|!s.is_empty()).collect::<Vec<_>>().join(" ");
    let context_fields = ["segment","products","audience","difficulties","goals","needs","interests"]
        .into_iter().map(|key|text(contact,key))
        .chain(["store","owner"].into_iter().flat_map(|key|persona[key].as_object().into_iter().flat_map(|map|map.values().filter_map(Value::as_str))))
        .chain(history.iter().flat_map(|entry|["message","reply","interests","objections"].map(|key|text(&entry.value,key))))
        .collect::<Vec<_>>().join(" ");
    let normalized = searchable(&context_fields);
    let mut seen = HashSet::new();
    let matched: Vec<_> = words(&normalized).filter(|word|typed.contains(word) && seen.insert(*word)).collect();
    let company = searchable(text(contact,"company"));
    let phrase = |value:&str| WORDS.find_iter(value).map(|m|m.as_str()).collect::<Vec<_>>().join(" ");
    let company_mentioned = !company.is_empty() && format!(" {} ",phrase(&message_text)).contains(&format!(" {} ",phrase(&company)));
    let personalized = if matched.len() >= 2 || company_mentioned && !matched.is_empty() {2}
        else if company_mentioned || !matched.is_empty() {1} else {0};
    let count = WORDS.find_iter(&message_text).count();
    let longest = message_text.split(['.','!','?','\n']).map(|s|s.split_whitespace().count()).max().unwrap_or(0);
    let clear = if (8..=90).contains(&count) && longest <= 36 {2} else if count >= 4 {1}else{0};

    macro_rules! matches_text {
        ($value:expr, $pattern:literal) => {{
            static PATTERN: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
            PATTERN.is_match($value)
        }};
    }
    let addresses = words(&searchable(&objections)).any(|word|typed.contains(word));
    let purpose = addresses || matches_text!(&message_text,r"\b(ajudar|apoiar|propost\w*|soluc\w*|projeto|servico\w*|consultoria|reduzir|melhorar|aumentar|economizar|implanta\w*|avaliar|retom\w*|acompanhar|enviad\w*|continuar|anterior|andamento|conversamos|combinamos|agendar|marcar|reuniao|chamada|horario|agenda|call|minutos)\b");
    let objective = if purpose {2} else if !matched.is_empty(){1}else{0};
    let request = matches_text!(&message_text,r"\b(podemos|poderia|pode|teria|gostaria|confirme|confirmar|responda|responder|envie|me avise|que tal|faz sentido|conseguimos)\b");
    let action = matches_text!(&message_text,r"\b(agendar|conversar|conversa|revisar|avaliar|ligar|marcar|enviar|confirmar|horario|reuniao|minutos|disponibilidade|retorno|feedback)\b");
    let next = if request && action {2}else if request || action && message_text.contains('?'){1}else{0};
    let pressure = matches_text!(&message_text,r"\b(ultima chance|compre agora|responda agora|voce (precisa|tem que)|garantia de resultado)\b")
        || matches_text!(message,r"[A-ZÀ-Ý]{5,}(?:\s+[A-ZÀ-Ý]{5,})+");
    let formal = matches_text!(&searchable(text(&persona["owner"],"communication")),r"\b(formal|tecnic[ao])\b");
    let casual = matches_text!(&message_text,r"\b(e ai|fala ai|mano|bora|vc|blz)\b");
    let tone = if pressure {0}else if formal && casual {1}else{2};
    let criteria = [
        ("Clareza",clear,if clear == 2 {"A mensagem tem extensão adequada e frases diretas."} else if count < 8 {"Dê contexto suficiente para o cliente entender a mensagem."}else{"Encurte frases longas e mantenha uma ideia principal."}.into()),
        ("Personalização",personalized,if !matched.is_empty() {format!("Termos em comum com o contexto registrado: {}.",matched.iter().take(4).copied().collect::<Vec<_>>().join(", "))}
            else if company_mentioned {"A empresa aparece no texto. Conecte a abordagem a uma necessidade ou interação registrada.".into()}else{"Relacione a mensagem a um fato da empresa, a uma prioridade ou a uma conversa anterior.".into()}),
        ("Objetivo do contato",objective,if purpose {"O texto indica um motivo para entrar em contato com o cliente."}else{"Explique por que você está entrando em contato e o que deseja tratar."}.into()),
        ("Próximo passo",next,if next == 2 {"Há um pedido com uma ação identificável."}else{"Indique uma ação simples que o cliente possa confirmar ou responder."}.into()),
        ("Tom",tone,if tone == 2 {"O tom recebeu a pontuação máxima pelos critérios da simulação."}else if pressure {"Reduza a pressão e use um tom cordial."}else{"Ajuste a informalidade à preferência registrada."}.into()),
    ];
    let benefit = matches_text!(&message_text,r"\b(reduzir|melhorar|aumentar|economizar|ganhar|simplificar|acelerar|facilitar)\b");
    let context = first([text(contact,"goals"),text(contact,"needs"),text(&persona["store"],"improvements"),
        text(contact,"difficulties"),text(&persona["owner"],"priorities"),text(&persona["store"],"needs"),first(themes(history,"interests"))]);
    let mut revisions = Vec::new();
    if clear < 2 { revisions.push("Separe o motivo do contato e o pedido final em frases curtas.".to_owned()); }
    if !benefit { revisions.push(if context.is_empty() {"Conecte o serviço a um benefício concreto, como economia de tempo ou melhoria no atendimento.".into()}
        else {format!("Explique como o serviço ajuda nesta prioridade registrada: {}",context.chars().take(160).collect::<String>())}); }
    if !objections.is_empty() && !addresses { revisions.push("Reconheça a objeção registrada e ofereça uma alternativa que o cliente possa avaliar.".into()); }
    if personalized < 2 && !context.is_empty() { revisions.push("Use a prioridade registrada para substituir uma abertura genérica.".into()); }
    if tone < 2 { revisions.push("Troque termos de pressão ou informalidade por um convite cordial. Exemplo: “Podemos avaliar essa possibilidade juntos?”".into()); }
    if next < 2 { revisions.push("Encerre com uma pergunta específica. Exemplo: “Qual horário funciona para revisarmos a proposta?”".into()); }
    if revisions.is_empty() { revisions.push("Se já houver um prazo acordado, cite a data no pedido final para facilitar a resposta.".into()); }
    let observations = [
        json!({"label":"Persuasão","detail":if benefit {"O texto indica um benefício. Relacione-o a um resultado que o cliente consiga avaliar."}
            else {"Inclua um benefício específico do serviço para a necessidade do cliente."}}),
        json!({"label":"Objeções","detail":if addresses {"O texto menciona termos de uma objeção registrada. Confira se a resposta resolve a preocupação.".into()}
            else if objections.is_empty() {"O contexto cadastrado ainda está sem objeções registradas.".into()}
            else {format!("Objeção registrada para considerar: {}",objections.chars().take(180).collect::<String>())}}),
    ];
    let cutoff = cutoff(today);
    let events = events(db, &client.id);
    let candidate_probe = candidate_model().map(|model| {
        let history: Vec<_> = events.iter().rev().filter_map(|event| {
            let kind = text(event, "kind");
            let date = text(event, "date");
            let time = text(event, "time");
            let content = text(event, "text");
            (matches!(kind, "sent" | "received") && !content.is_empty()
                && (date < today || (date == today && time <= clock))).then_some((kind, content))
        }).take(2).collect();
        model.review(message, &history)
    });
    let replies: Vec<_> = events.iter().rev().filter(|event|text(event,"kind") == "received"
        && text(event,"date") >= cutoff.as_str() && text(event,"date") <= today).collect();
    let signal = reply_signal(&replies);
    let adjustment = signal.map_or(if replies.is_empty(){0}else{4},|(_,points,_)|points/2);
    let score: i32 = criteria.iter().map(|(_,points,_)|points).sum();
    let basis = if let Some((label,_,_)) = signal {
        format!("O texto foi avaliado com base no contexto cadastrado. Sinal recente do cliente: {}.",label.to_lowercase())
    } else if !replies.is_empty() { "A avaliação do texto considerou o contexto cadastrado e as respostas recentes do cliente.".into() }
    else { "A avaliação considerou o texto e o contexto cadastrado. Nenhuma resposta nos últimos 30 dias.".into() };
    json!({"score":score,"criteria":criteria.into_iter().map(|(label,points,detail):( &str,i32,String)|json!({"label":label,"points":points,"detail":detail})).collect::<Vec<_>>(),
        "observations":observations,"revisions":revisions,"positiveReplyChance":(12 + score * 7 + adjustment).max(5),
        "replyChanceBasis":basis,"method":"heuristic-v1","candidateProbe":candidate_probe})
}
