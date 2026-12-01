import { conversationHistory, type ChatEvent, type ChatMessage } from "./conversation-history";
import { clientSubtitle, dateLabel, localDate, localDateTime, signals, type Contact } from "./model";
import { avatar, emptyState, html, icon, pageHeading } from "./ui";
import { action, href, iconAction, noClients } from "./views";
import type { Inbox, WorkspaceData } from "./workspace-api";

const shortDate = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });

function preview(event: Inbox["lastEvent"]): string {
  if (!event) return "Sem mensagens registradas";
  if (event.kind === "no-reply") return "Sem resposta";
  const body = event.preview.trim().replace(/\s+/g, " ");
  const line = event.kind === "sent" ? "Você: " + body : body || "Anotação";
  return line.length > 100 ? line.slice(0, 99) + "…" : line;
}

function shortDateLabel(day: string): string {
  const parsed = new Date(day + "T12:00:00");
  return Number.isNaN(parsed.getTime()) ? "—" : shortDate.format(parsed);
}

export function conversationClientRows(data: WorkspaceData, activeId: string): string {
  const clients = data.remote.inbox;
  if (!clients) return emptyState("Lista de conversas indisponível", "", "conversation");
  if (!clients.length) return emptyState("Nenhum cliente encontrado", "Busque pelo nome ou pela empresa.");

  return `<ul class="conversation-clients">${clients.map(({ client, lastEvent: last }) => {
    const subtitle = clientSubtitle(client);
    return `<li>
    <a class="conversation-client" href="${href("conversas", client.id)}"${client.id === activeId ? ' aria-current="page"' : ""}>
      ${avatar(client.name)}
      <span class="conversation-client-text">
        <strong>${html(client.name)}</strong>
        ${subtitle ? `<small>${html(subtitle)}</small>` : ""}
        <span class="conversation-preview">${html(preview(last))}</span>
      </span>
      ${last ? `<time datetime="${html(last.date)}">${html(shortDateLabel(last.date))}</time>` : ""}
    </a></li>`;
  }).join("")}</ul>`;
}

function messageBubble(event: ChatMessage, clientName: string): string {
  const { kind, record, text, date, time } = event;
  const author = kind === "sent" ? "Você" : kind === "received" ? clientName : "Anotação";
  const details = kind === "received" || !record.reply ? ([
    ["Objeções", record.objections], ["Interesses", record.interests], ["Sinal", record.signal === signals[0] ? "" : record.signal],
  ] as const).filter(([, value]) => Boolean(value)) : [];
  return `<li class="conversation-message conversation-${kind}">
    <div class="conversation-message-heading"><strong>${html(author)}</strong><span>${html(record.channel)}</span></div>
    ${text ? `<p class="conversation-body">${html(text)}</p>` : ""}
    ${details.length ? `<dl class="conversation-details">${details.map(([label, value]) =>
      `<div><dt>${html(label)}</dt><dd>${html(value)}</dd></div>`).join("")}</dl>` : ""}
    <div class="conversation-message-footer">
      ${time ? `<time datetime="${html(date + "T" + time)}">${html(time.slice(0, 5))}</time>` : '<span>Horário indisponível</span>'}
      <div class="conversation-message-actions">
        ${iconAction("Editar registro da conversa", "edit", "edit-conversation", record.id)}
        ${iconAction("Excluir registro da conversa", "trash", "delete-conversation", record.id)}
      </div>
    </div>
  </li>`;
}

function conversationDays(events: readonly ChatEvent[], date: string, clientName: string): string {
  const days = new Map<string, ChatEvent[]>();
  for (const event of events) {
    if (date && event.date !== date) continue;
    const group = days.get(event.date);
    if (group) group.push(event);
    else days.set(event.date, [event]);
  }
  if (!days.size) return date
    ? emptyState("Nenhum registro nesta data", "Escolha outro dia ou limpe o filtro.", "calendar")
    : emptyState("Sem mensagens registradas", "Registre uma mensagem para começar o histórico.", "conversation");

  return Array.from(days, ([day, entries]) => `<section class="conversation-day">
    <h3><time datetime="${html(day)}">${html(dateLabel(day))}</time></h3>
    <ol>${entries.map((event) => event.kind === "no-reply"
      ? `<li class="conversation-no-reply"><span>${icon("calendar")}Sem resposta</span>
        ${iconAction("Remover marcação de sem resposta", "trash", "delete-no-reply", day)}</li>`
      : messageBubble(event, clientName)).join("")}</ol>
  </section>`).join("");
}

function chatComposer(client: Contact): string {
  return `<footer class="conversation-controls">
    <div class="conversation-register-tools">
      ${action("Marcar sem resposta", "calendar", "mark-no-reply", client.id)}
    </div>
    <form id="chat-composer" class="conversation-composer" data-contact-id="${html(client.id)}">
      <label class="form-field"><span class="sr-only">Data e horário da mensagem</span>
        <input type="datetime-local" name="timestamp" value="${localDateTime()}" required>
      </label>
      <label class="form-field"><span class="sr-only">Mensagem</span>
        <textarea name="chatMessage" rows="1" maxlength="4000" placeholder="Digite a mensagem…" required></textarea>
      </label>
      <div class="conversation-send">
        <button class="button primary" type="submit" data-chat-send aria-controls="chat-send-options" aria-expanded="false">
          ${icon("arrow")} Enviar
        </button>
        <div class="quick-create-options conversation-send-options" id="chat-send-options" role="group" aria-label="Registrar mensagem como" hidden>
          <button type="submit" name="direction" value="sent">${icon("arrow")} Como eu <kbd>Enter + A</kbd></button>
          <button type="submit" name="direction" value="received">${icon("back")} Como cliente <kbd>Enter + B</kbd></button>
        </div>
      </div>
    </form>
  </footer>`;
}

function chatPane(client: Contact, events: readonly ChatEvent[], date: string, days: number | null): string {
  const subtitle = clientSubtitle(client);
  const pending = days === null ? "" : days === 0 ? "Sem resposta hoje" :
    days === 1 ? "Sem resposta há 1 dia" : `Sem resposta há ${days} dias`;
  return `<section class="conversation-pane" aria-labelledby="conversation-title">
    <header class="conversation-header">
      <div class="conversation-recipient">
        <a class="icon-button conversation-back" href="${href("conversas")}" aria-label="Voltar à lista de clientes">${icon("back")}</a>
        ${avatar(client.name)}
        <div><h2 id="conversation-title" tabindex="-1">${html(client.name)}</h2>
          ${subtitle ? `<p>${html(subtitle)}</p>` : ""}
          ${pending ? `<span class="badge tone-amber"><i></i>${html(pending)}</span>` : ""}</div>
      </div>
      <div class="conversation-filters">
        <label class="form-field"><span>Filtrar por data</span>
          <input type="date" data-chat-date value="${html(date)}" max="${localDate()}">
        </label>
        <button type="button" class="icon-button" data-action="clear-chat-date" aria-label="Limpar filtro de data" title="Limpar filtro de data"${date ? "" : " disabled"}>${icon("close")}</button>
        ${action("Importar CSV", "note", "import-conversations", client.id)}
      </div>
    </header>
    <div class="conversation-history" data-chat-history tabindex="0" role="region" aria-label="Linha do tempo da conversa">
      ${conversationDays(events, date, client.name)}
    </div>
    ${chatComposer(client)}
  </section>`;
}

export function conversationView(data: WorkspaceData, contactId: string, filters: { query: string; date: string }): string {
  const description = "Histórico de mensagens registradas manualmente ou importadas por CSV.";
  if (!data.contacts.length && !filters.query) return noClients("Conversas", description);
  const client = data.contacts.find(({ id }) => id === contactId);
  return pageHeading("Conversas", description) + `<div class="panel conversation-workspace${client ? " has-conversation" : ""}">
    <section class="conversation-directory" aria-labelledby="conversation-directory-title">
      <header><h2 id="conversation-directory-title" tabindex="-1">Clientes</h2>
        <label class="field-search">${icon("search")}
          <input type="search" data-chat-search placeholder="Buscar cliente" aria-label="Buscar por nome ou empresa" value="${html(filters.query)}">
        </label>
      </header>
      <div class="conversation-directory-rows" data-chat-clients>${conversationClientRows(data, contactId)}</div>
    </section>
    ${client ? chatPane(client, conversationHistory(data, client.id), filters.date, data.remote.events?.daysWithoutReply ?? null) : `<div class="conversation-placeholder">
      ${emptyState("Selecione um cliente", "Escolha um cliente para ver ou registrar mensagens.", "conversation")}</div>`}
  </div>`;
}
