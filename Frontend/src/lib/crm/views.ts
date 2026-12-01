import { clientPicker } from "./forms";
import { recoverableCount } from "./legacy-recovery";
import { conversationHistory, type ChatEvent } from "./conversation-history";
import { clientEstimates } from "./model-workspace";
import {
  clientLabel, clientSubtitle, dateLabel, isClosed, legacyPersonaFields, personaFields, stages, type Contact,
} from "./model";
import { readLegacyData } from "./store";
import { potential, type Deal, type MessageResult, type Search, type WorkspaceData } from "./workspace-api";
import type { Page } from "./api";
import { avatar, badge, emptyState, html, icon, options, pageHeading, type Icon } from "./ui";

export const navigation = [
  { id: "dashboard", label: "Visão geral", icon: "grid" },
  { id: "contatos", label: "Clientes", icon: "users" },
  { id: "funil", label: "Funil de vendas", icon: "pipeline" },
  { id: "conversas", label: "Conversas", icon: "conversation" },
  { id: "assistente", label: "Avaliar mensagem", icon: "sparkles" },
  { id: "treinamento", label: "Estimativas", icon: "chart" },
] as const satisfies readonly { id: string; label: string; icon: Icon }[];

export type View = typeof navigation[number]["id"];
export type Filters = { query: string; status: string; segment: string; page: number; pending?: boolean };
export type MessageEvaluation = { message: string; result?: MessageResult };

export function href(view: View, id = ""): string {
  return "#" + view + (id ? "/" + encodeURIComponent(id) : "");
}

export function action(label: string, symbol: Icon, command: string, id = "", style = "secondary"): string {
  return `<button type="button" class="button ${style}" data-action="${command}" data-id="${html(id)}">${icon(symbol)}${html(label)}</button>`;
}

export function iconAction(label: string, symbol: Icon, command: string, id: string): string {
  return `<button type="button" class="icon-button${symbol === "trash" ? " destructive" : ""}" data-action="${command}"
    data-id="${html(id)}" aria-label="${html(label)}" title="${html(label)}">${icon(symbol)}</button>`;
}

export function link(label: string, view: View, id = "", symbol: Icon = "arrow"): string {
  return `<a href="${href(view, id)}" class="button secondary">${html(label)}${icon(symbol)}</a>`;
}

export function identity(client: Pick<Contact, "id" | "name" | "company">): string {
  const subtitle = clientSubtitle(client);
  return `<a class="identity" href="${href("contatos", client.id)}">${avatar(client.name)}
    <span><strong>${html(client.name)}</strong>${subtitle ? `<small>${html(subtitle)}</small>` : ""}</span></a>`;
}

export function panelHeading(title: string, description = "", controls = ""): string {
  return `<div class="panel-heading"><div><h2>${html(title)}</h2>
    ${description ? `<p>${html(description)}</p>` : ""}</div>${controls}</div>`;
}

function fields(items: readonly (readonly [string, string])[]): string {
  return `<dl class="profile-fields">${items.map(([label, value]) =>
    `<div><dt>${html(label)}</dt><dd>${html(value || "—")}</dd></div>`).join("")}</dl>`;
}

function filterSelect(label: string, key: string, choices: readonly string[], value: string): string {
  return `<label class="select-button"><span class="sr-only">${html(label)}</span><select data-filter="${key}">
    <option value="">${html(label)}</option>${options(choices, value)}</select>${icon("down")}</label>`;
}

function filterSearch(value: string, placeholder: string): string {
  return `<label class="field-search">${icon("search")}<input type="search" placeholder="${html(placeholder)}"
    aria-label="${html(placeholder)}" data-query value="${html(value)}"></label>`;
}

function table(headers: readonly string[], rows: string): string {
  return `<div class="table-scroll"><table><thead><tr>${headers.map((label) =>
    `<th scope="col">${label ? html(label) : '<span class="sr-only">Ações</span>'}</th>`).join("")}</tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function paginated<T>({ items, page, pageSize, total }: Page<T>, display: (visible: T[]) => string): string {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return display(items) + `<footer class="table-footer">
    <span>${total} ${total === 1 ? "registro" : "registros"}</span>
    ${pages > 1 ? `<div class="pagination">
      <button type="button" class="icon-button" data-page="${page - 1}" aria-label="Página anterior"${page <= 1 ? " disabled" : ""}>${icon("left")}</button>
      <span>${page} de ${pages}</span>
      <button type="button" class="icon-button" data-page="${page + 1}" aria-label="Próxima página"${page >= pages ? " disabled" : ""}>${icon("right")}</button></div>` : ""}
  </footer>`;
}

export function clientRows(data: WorkspaceData): string {
  const page = data.remote.clientPage;
  if (!page) return emptyState("Lista de clientes indisponível", "", "users");
  if (!page.items.length) return emptyState("Nenhum cliente encontrado", "Cadastre um cliente ou ajuste os filtros.", "users");
  return paginated(page, (visible) => table(
    ["Cliente", "Segmento", "Relacionamento", ""],
    visible.map((item) => `<tr><td>${identity(item)}</td><td>${html(item.segment || "—")}</td><td>${badge(item.status)}</td>
      <td><div class="row-actions">
        ${iconAction("Editar " + item.name, "edit", "contact", item.id)}
        ${iconAction("Excluir " + item.name, "trash", "delete-contact", item.id)}</div></td></tr>`).join(""),
  ));
}

export function clientList(data: WorkspaceData, filters: Filters): string {
  const facets = data.remote.facets;
  const recovery = readLegacyData();
  return pageHeading("Clientes", "Dados de contato, perfil comercial e acompanhamento.",
    recovery && recoverableCount(recovery.data) > 0
      ? action("Recuperar dados locais", "note", "restore-legacy") : "") +
    `<section class="panel"><div class="filters">${filterSearch(filters.query, "Buscar clientes")}
      <div class="filter-options">${filterSelect("Segmento", "segment", facets?.segments ?? [], filters.segment)}
        ${filterSelect("Relacionamento", "status", facets?.statuses ?? [], filters.status)}
        <label class="select-button"><span class="sr-only">Atividades</span><select data-pending-filter>
          <option value="">Atividades</option><option value="pending"${filters.pending ? " selected" : ""}>Contatos pendentes</option>
        </select>${icon("down")}</label></div></div>
      <div data-results>${clientRows(data)}</div></section>`;
}

export function clientDetail(data: WorkspaceData, client?: Contact, selectedTab = "client-detail-tab-geral"): string {
  if (!client) return pageHeading("Cliente indisponível", "Selecione um cliente cadastrado.", link("Ver clientes", "contatos"));
  const tabs = [
    { id: "geral", label: "Geral", content: clientOverview(data, client) },
    { id: "info", label: "Info", content: clientInfo(data, client) },
    { id: "mensagens", label: "Histórico de mensagens", content: clientMessageLog(data, client) },
  ].map((tab) => ({ ...tab, tabId: `client-detail-tab-${tab.id}`, panelId: `client-detail-panel-${tab.id}` }));

  return `<a class="back-link" href="#contatos">${icon("back")} Clientes</a>` +
    pageHeading(client.name, clientSubtitle(client), action("Editar cliente", "edit", "contact", client.id)) +
    `<div class="customer-workspace">
      <div class="client-detail-tabs" role="tablist" aria-label="Ficha do cliente">
        ${tabs.map(({ label, tabId, panelId }) => `<button type="button" role="tab" id="${tabId}"
          aria-controls="${panelId}" aria-selected="${tabId === selectedTab}" tabindex="${tabId === selectedTab ? 0 : -1}">${html(label)}</button>`).join("")}
      </div>
      ${tabs.map(({ content, tabId, panelId }) => `<div class="customer-tab-panel" role="tabpanel" id="${panelId}"
        aria-labelledby="${tabId}" tabindex="0"${tabId === selectedTab ? "" : " hidden"}>${content}</div>`).join("")}
    </div>`;
}

function clientOverview(data: WorkspaceData, client: Contact): string {
  const opportunities = data.remote.deals;
  return `${conversionPanel(data, client)}
    <section class="panel">${panelHeading("Oportunidades")}
      ${opportunities?.length ? `<div class="client-opportunities">${opportunities.map((item) => opportunityCard(item, false)).join("")}</div>`
        : emptyState("Sem oportunidades", "As oportunidades cadastradas no funil para este cliente aparecem aqui.", "pipeline")}</section>`;
}

function clientInfo(data: WorkspaceData, client: Contact): string {
  return `<div class="client-info-grid">
    <section class="panel">${panelHeading("Contato", "", badge(client.status))}
      <div class="profile-body">
        ${fields([["E-mail", client.email], ["Telefone", client.phone],
          ...(client.nextContact ? [["Próximo contato", dateLabel(client.nextContact)] as const] : [])])}
        ${fields([["Nota", client.notes]])}
      </div></section>
    <section class="panel">${panelHeading("Informações")}
      <div class="profile-body">${fields([["Segmento", client.segment], ["Porte", client.size],
        ["Função (o que vende)", client.products], ["Presença digital", client.digitalPresence]])}</div></section>
    ${approachPanel(data, client)}
  </div>`;
}

function clientMessageLog(data: WorkspaceData, client: Contact): string {
  const messages = conversationHistory(data, client.id)
    .filter(({ kind }) => kind === "sent" || kind === "received");
  return `<section class="panel client-message-log">${panelHeading("Histórico de mensagens", "Mais recentes primeiro.")}
    ${messages.length ? messageTimeline(messages, client, true)
      : emptyState("Sem mensagens enviadas ou recebidas", "As mensagens registradas em Conversas aparecem aqui.", "conversation")}</section>`;
}

export function noClients(title: string, description: string): string {
  return pageHeading(title, description) + `<section class="panel">${emptyState("Nenhum cliente cadastrado", "Cadastre um cliente para começar.", "users")}</section>`;
}

function approachPanel(data: WorkspaceData, client: Contact): string {
  const persona = data.persona;
  const interpretations = data.remote.insights;
  const insights = interpretations ? [...interpretations.store, ...interpretations.owner] : [];
  const previousItems: [string, string][] = [["Cargo", client.role], ["Localização", client.location],
    ["Público-alvo", client.audience], ["Objetivos", client.goals ?? ""], ["Interesses", client.interests ?? ""]];
  for (const kind of ["store", "owner"] as const) {
    for (const [key, label] of Object.entries(legacyPersonaFields[kind])) {
      const value = persona?.[kind]?.[key];
      if (value) previousItems.push([label, value]);
    }
  }
  const savedItems = previousItems.filter(([, value]) => value);
  return `<section class="panel client-approach">${panelHeading("Abordagem")}
    <div class="profile-body">
      ${fields([["Dificuldade", client.difficulties ?? ""],
        ...Object.entries(personaFields.store).map(([key, label]) => [label, persona?.store[key] ?? ""] as const),
        [personaFields.owner.objections, persona?.owner.objections ?? ""], ["Necessidades", client.needs ?? ""]])}
      ${insights.length ? `<div class="persona-interpretation"><h3>Interpretação por regras</h3>
        <ul class="insight-list">${insights.map(({ text, evidence }) =>
          `<li>${html(text)}<small>Base registrada · ${html(evidence)}</small></li>`).join("")}</ul></div>` : ""}
      ${savedItems.length ? `<details class="draft-context"><summary>Dados anteriores</summary>${fields(savedItems)}</details>` : ""}
    </div></section>`;
}

export function assistantView(data: WorkspaceData, client?: Contact, evaluation?: MessageEvaluation): string {
  const description = "Consulte o contexto do cliente e avalie sua mensagem antes de enviá-la.";
  if (!client) return noClients("Avaliador de mensagens", description);
  return pageHeading("Avaliador de mensagens", description, clientPicker(data.contacts, client.id)) + evaluationPanels(data, client, evaluation);
}

function evaluationHistory(data: WorkspaceData, client: Contact): string {
  const history = conversationHistory(data, client.id);
  if (!history.length) return emptyState("Sem mensagens registradas", "O histórico deste cliente aparece aqui.", "conversation");
  return messageTimeline(history, client);
}

function messageTimeline(events: readonly ChatEvent[], client: Contact, showDirection = false): string {
  const labels = {
    sent: showDirection ? "Enviada · Você" : "Você",
    received: showDirection ? `Recebida · ${client.name}` : client.name,
    note: "Anotação",
    "no-reply": "Sem resposta",
  };
  return `<ol class="timeline${showDirection ? "" : " evaluation-history"}">${[...events].reverse().map((event) => {
    const date = event.date + (event.time ? `T${event.time}` : "");
    return `<li data-message-kind="${event.kind}"><span class="timeline-icon">${icon(event.kind === "no-reply" ? "calendar" : "conversation")}</span>
      <div><div class="timeline-heading"><strong>${html(labels[event.kind])}</strong>
        <time datetime="${html(date)}">${html(dateLabel(event.date))}${event.time ? ` · ${html(event.time)}` : ""}</time></div>
        ${event.kind !== "no-reply" && event.text ? `<p>${html(event.text)}</p>` : ""}</div></li>`;
  }).join("")}</ol>`;
}

function evaluationPersona(data: WorkspaceData, client: Contact): string {
  const persona = data.persona;
  const items: [string, string | undefined][] = [
    ["Nome", client.name], ["Empresa", clientSubtitle(client)], ["Cargo", client.role],
    ["Segmento", client.segment], ["Porte", client.size], ["Função (o que vende)", client.products],
    ["Presença digital", client.digitalPresence], ["Público-alvo", client.audience || persona?.store.audience],
    ["Dificuldade", client.difficulties || persona?.owner.challenges], ["Necessidades", client.needs || persona?.store.needs],
    ["Objetivos", client.goals || persona?.owner.goals], ["Interesses", client.interests || persona?.owner.interests],
    ["Comportamento", persona?.owner.behavior], ["Estilo de comunicação", persona?.owner.communication],
    ["Prioridades", persona?.owner.priorities], ["Motivações de compra", persona?.owner.motivations],
    ...Object.entries(personaFields.store).map(([key, label]): [string, string | undefined] => [label, persona?.store[key]]),
    [personaFields.owner.objections, persona?.owner.objections], ["Nota", client.notes],
  ];
  return fields(items.flatMap(([label, value]) => value?.trim() ? [[label, value] as const] : []));
}

function evaluationPanels(data: WorkspaceData, client: Contact, evaluation?: MessageEvaluation): string {
  return `<div class="message-evaluation">
      <section class="panel evaluation-context">${panelHeading("Informações")}
        <div class="evaluation-tabs" data-evaluation-tabs role="tablist" aria-label="Informações do cliente">
          <button type="button" role="tab" id="evaluation-history-tab" aria-controls="evaluation-history" aria-selected="true">Mensagens</button>
          <button type="button" role="tab" id="evaluation-persona-tab" aria-controls="evaluation-persona" aria-selected="false" tabindex="-1">Persona</button>
        </div>
        <div class="evaluation-context-body" role="tabpanel" id="evaluation-history" aria-labelledby="evaluation-history-tab" tabindex="0">
          ${evaluationHistory(data, client)}</div>
        <div class="profile-body evaluation-context-body" role="tabpanel" id="evaluation-persona" aria-labelledby="evaluation-persona-tab" tabindex="0" hidden>
          ${evaluationPersona(data, client)}</div>
      </section>
      <section class="panel">${panelHeading("Mensagem")}
        <form class="profile-body feature-form" id="assistant-form" data-contact-id="${html(client.id)}">
          <label class="form-field"><span class="sr-only">Sua mensagem</span>
            <textarea id="evaluation-message" name="message" rows="6" maxlength="4000" required
              placeholder="Escreva ou cole a mensagem que você quer avaliar.">
${html(evaluation?.message ?? "")}</textarea></label>
          <button type="submit" class="button primary">${icon("sparkles")}Avaliar mensagem</button>
        </form></section>
      <section class="panel evaluation-result">${panelHeading("Resultado")}
        <div id="evaluation-feedback" class="profile-body">${evaluationFeedback(evaluation?.result)}</div></section>
    </div>`;
}

export function evaluationFeedback(result?: MessageResult): string {
  if (!result) return emptyState("Aguardando avaliação", "Preencha a mensagem e clique em Avaliar mensagem.", "sparkles");
  const modelScore = result.candidateProbe?.score;
  const hasModelScore = typeof modelScore === "number" && modelScore >= 0 && modelScore <= 1;
  const label = hasModelScore ? "Pontuação experimental da IA" : "Nota da mensagem por regras";
  const points = hasModelScore ? Math.round(modelScore * 100) : result.score;
  const scale = hasModelScore ? 100 : 10;
  const context = hasModelScore ? "O modelo estima fechamento de vendas de planos de academia. O treino usou conversas sintéticas em inglês."
    : result.candidateProbe ? "O modelo não encontrou trechos da mensagem no seu vocabulário." : "Modelo experimental indisponível.";

  return `<div class="score-display evaluation-score" data-evaluation-score role="group" tabindex="-1"
    aria-label="${label}, ${points} de ${scale}">
    <div class="evaluation-score-line"><strong>${points}</strong><span>/ ${scale}</span></div>
    <h3>${label}</h3>
    <p class="muted-note">${context}</p>
  </div>${result.revisions.length ? `<div class="evaluation-suggestions"><h3>Sugestões por regras</h3>
    ${narrative(result.revisions.slice(0, 3), "")}</div>` : ""}`;
}

function score(value: number): string {
  return `<div class="score-display"><div><strong>${value}%</strong>${badge(potential(value))}</div>
    <progress max="100" value="${value}" aria-label="Estimativa de conversão">${value}%</progress></div>`;
}

function narrative(items: string[], fallback: string): string {
  return items.length ? `<ul class="insight-list">${items.map((item) => `<li>${html(item)}</li>`).join("")}</ul>`
    : `<p class="muted-note">${html(fallback)}</p>`;
}

function conversionPanel(data: WorkspaceData, client: Contact): string {
  const selected = data.remote.estimate;
  if (!selected) return `<section class="panel">${emptyState("Estimativa indisponível", "", "target")}</section>`;
  return `<section class="panel">${panelHeading("Previsão de conversão", clientLabel(client))}
    <div class="profile-body">${score(selected.score)}
      <p class="confidence"><strong>Confiança da estimativa · ${html(selected.confidence)}</strong><span>${html(selected.basis)}</span></p>
      ${fields(selected.factors.map(({ label, points }) => [label, (points > 0 ? "+" : "") + points + " pp"] as const))}
      <p class="muted-note">Estimativa por regras${selected.total !== selected.score ? " · escala de 0% a 99%" : ""}.</p>
    </div></section>`;
}

function opportunityCard(item: Deal, inPipeline: boolean): string {
  const updated = item.changes.at(-1)?.date ?? "";
  const prediction = item.estimate;
  return `<article class="opportunity-card"${inPipeline ? ` data-opportunity="${html(item.id)}" draggable="true"` : ""}>
    <div class="opportunity-title"><h3>${html(item.title)}</h3>${inPipeline ? `<div class="row-actions">
      ${iconAction("Editar oportunidade", "edit", "edit-opportunity", item.id)}
      ${iconAction("Excluir oportunidade", "trash", "delete-opportunity", item.id)}</div>` : ""}</div>
    ${inPipeline ? identity(item.client) : ""}
    ${item.notes ? `<p class="muted-note">${html(item.notes)}</p>` : ""}
    ${prediction ? `<details class="opportunity-history"><summary>Conversão estimada por regras · <strong>${prediction.score}%</strong></summary>
      <p>Confiança da estimativa · ${html(prediction.confidence)}</p>
      ${fields(prediction.factors.map(({ label, points }) => [label, (points > 0 ? "+" : "") + points + " pp"] as const))}
      ${narrative(prediction.actions.slice(0, 1), "")}</details>` : ""}
    ${inPipeline ? `<label class="select-button"><span class="sr-only">Etapa de ${html(item.title)}</span>
      <select data-move-opportunity="${html(item.id)}">${options(stages, item.stage)}</select>${icon("down")}</label>`
      : `<div>${badge(item.stage)}</div>`}
    ${updated ? `<small>Etapa atual desde ${html(dateLabel(updated))}</small>` : ""}
    ${!inPipeline && item.changes.length > 1 ? `<details class="opportunity-history"><summary>Histórico de etapas</summary>
      <ul>${[...item.changes].reverse().map(({ stage, date }) => `<li>${html(stage)} · ${html(dateLabel(date))}</li>`).join("")}</ul></details>` : ""}
    ${inPipeline && isClosed(item.stage) ? `<button type="button" class="plain-link text-link" data-action="capture-opportunity"
      data-id="${html(item.id)}">Registrar exemplo</button>` : ""}
  </article>`;
}

export function pipelineRows(data: WorkspaceData): string {
  const deals = data.remote.deals;
  if (!deals) return emptyState("Funil indisponível", "", "pipeline");
  return `<div class="pipeline-board" role="region" aria-label="Etapas do funil" tabindex="0">${stages.map((stage, index) => {
    const items = deals.filter((item) => item.stage === stage);
    return `<section class="pipeline-column" data-stage="${stage}">
      <header><h2>${stage}</h2><span class="pipeline-count">${items.length}</span>
        ${iconAction("Adicionar em " + stage, "plus", "new-stage-opportunity", String(index))}</header>
      ${items.length ? items.map((item) => opportunityCard(item, true)).join("")
        : '<p class="pipeline-empty">Nenhuma oportunidade</p>'}
    </section>`;
  }).join("")}</div>`;
}

export function pipelineView(data: WorkspaceData, filters: Filters): string {
  const hasClients = data.remote.hasClients;
  const heading = pageHeading("Funil de vendas", "Arraste os cartões ou selecione uma etapa em cada oportunidade.",
    hasClients ? action("Nova oportunidade", "plus", "new-opportunity", "", "primary") : link("Ver clientes", "contatos"));
  if (!hasClients) return heading + `<section class="panel">${emptyState("Nenhum cliente cadastrado", "Cadastre um cliente para criar a primeira oportunidade.", "pipeline")}</section>`;
  return heading + `<section class="panel pipeline-panel">
    <div class="filters">${filterSearch(filters.query, "Buscar oportunidades")}</div>
    <div data-results>${pipelineRows(data)}</div></section>`;
}

export function estimatesView(data: WorkspaceData): string {
  return pageHeading("Estimativa por cliente",
    "Estimativas por regras com base nas conversas dos últimos 30 dias. Abra um cliente para ver os sinais considerados.") + clientEstimates(data);
}

export function searchResults(server?: Search): string {
  if (!server) return '<p class="search-hint">Busque por nome, empresa, segmento ou título de exemplo.</p>';
  const { clients, examples } = server;
  const row = (url: string, title: string, subtitle: string, symbol: Icon) =>
    `<a class="search-result" href="${url}" data-search-result>${icon(symbol)}
      <span>${html(title)}<small>${html(subtitle)}</small></span>${icon("right")}</a>`;
  if (!clients.length && !examples.length) return '<p class="search-hint">Nenhum resultado encontrado.</p>';
  return (clients.length ? `<div class="search-group"><h3>Clientes</h3>${clients.map((client) =>
    row(href("contatos", client.id), client.name, clientSubtitle(client), "users")).join("")}</div>` : "") +
    (examples.length ? `<div class="search-group"><h3>Exemplos</h3>${examples.map((item) =>
      row(href("treinamento", item.id), item.title, item.outcome, "flask")).join("")}</div>` : "");
}
