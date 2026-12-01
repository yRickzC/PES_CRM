import {
  channels, clientLabel, contactStatuses, digitalPresences, interactionDate, interactionTime, localDate, localDateTime,
  outcomes, personaFields, signals, sizes, stages,
  type Contact, type Conversation, type Opportunity, type Persona, type PersonaKind, type PersonaProfile, type Stage, type TrainingExample,
} from "./model";
import { html, icon, options } from "./ui";

function field(label: string, key: string, value = "", type = "text", required = false, limits = ""): string {
  const length = ["text", "tel", "email"].includes(type) ? ' maxlength="200"' : "";
  return `<label class="form-field"><span>${html(label)}${required ? " <i>*</i>" : ""}</span>
    <input type="${type}" name="${key}" value="${html(value)}"${required ? " required" : ""}${length}${limits}></label>`;
}

function select(label: string, key: string, values: readonly string[], value = "", optional = false): string {
  const choices = value && !values.includes(value) ? [...values, value] : values;
  return `<label class="form-field"><span>${html(label)}</span><select name="${key}">
    ${optional ? '<option value="">Selecione</option>' : ""}${options(choices, value)}</select></label>`;
}

function notes(label: string, key: string, value = "", required = false, rows = 2): string {
  return `<label class="form-field full"><span>${html(label)}${required ? " <i>*</i>" : ""}</span>
    <textarea name="${key}" rows="${rows}" maxlength="4000"${required ? " required" : ""}>${html(value)}</textarea></label>`;
}

function formatClientPhone(value: string): string {
  const trimmed = value.trim();
  if (!/^\+?[\d ().-]*$/.test(trimmed)) return value;
  const digits = trimmed.replace(/\D/g, "");
  const brazilianCode = trimmed.startsWith("+55") || (trimmed.startsWith("55") && digits.length >= 12);
  if (trimmed.startsWith("+") && !brazilianCode) return value;
  const national = brazilianCode ? digits.slice(2) : digits;
  if (national.length > 11) return value;

  const prefix = brazilianCode ? "+55" : "";
  if (!national) return prefix;
  const area = `(${national.slice(0, 2)}`;
  const number = national.slice(2);
  const split = number.length === 9 ? 5 : 4;
  const local = number.length > split ? `${number.slice(0, split)}-${number.slice(split)}` : number;
  return `${prefix ? prefix + " " : ""}${area}${local ? ") " + local : ""}`;
}

export function maskClientPhone(input: HTMLInputElement): void {
  const { value, selectionStart, selectionEnd, selectionDirection } = input;
  const formatted = formatClientPhone(value);
  if (value === formatted) return;
  input.value = formatted;
  if (selectionStart === null || selectionEnd === null) return;

  const position = (offset: number): number => {
    if (offset === 0) return 0;
    let digitsBefore = value.slice(0, offset).replace(/\D/g, "").length;
    if (digitsBefore === 0) return Math.max(0, formatted.search(/\d/));
    for (const digit of formatted.matchAll(/\d/g)) {
      if (--digitsBefore === 0) return digit.index + 1;
    }
    return formatted.length;
  };
  input.setSelectionRange(position(selectionStart), position(selectionEnd), selectionDirection ?? undefined);
}

export function deleteAcrossPhoneSeparator(input: HTMLInputElement, event: InputEvent): boolean {
  const { selectionStart: caret, selectionEnd, value } = input;
  if (caret === null || caret !== selectionEnd || !/^(?:\+55 )?\(/.test(value) || value !== formatClientPhone(value)) return false;
  const backward = event.inputType === "deleteContentBackward";
  if (!backward && event.inputType !== "deleteContentForward") return false;
  const adjacent = backward ? value[caret - 1] : value[caret];
  if (!adjacent || !/[ ()-]/.test(adjacent)) return false;

  const match = backward ? /\d[ ()-]+$/.exec(value.slice(0, caret)) : /^[ ()-]+\d/.exec(value.slice(caret));
  if (!match) return false;
  const start = backward ? match.index : caret;
  input.setRangeText("", start, start + match[0].length, "start");
  maskClientPhone(input);
  return true;
}

type FormTab = { label: string; fields: string };
type ModalOptions = { description?: string; destructive?: boolean; submitLabel?: string; scrollable?: boolean };

export function modal(title: string, fields: string | FormTab[], options: ModalOptions = {}): string {
  const { description = "", destructive = false, submitLabel = destructive ? "Excluir" : "Salvar", scrollable } = options;
  const tabbed = typeof fields !== "string";
  const tabs = tabbed ? `<div class="dialog-tabs" role="tablist" aria-label="Seções do cliente">
    ${fields.map(({ label }, index) => `<button type="button" role="tab" id="record-tab-${index}"
      aria-controls="record-panel-${index}" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${html(label)}</button>`).join("")}
    </div>` : "";
  const content = tabbed ? fields.map((tab, index) => `<div class="form-grid" role="tabpanel" id="record-panel-${index}"
    aria-labelledby="record-tab-${index}"${index === 0 ? "" : " hidden"}>${tab.fields}</div>`).join("")
    : fields ? `<div class="form-grid">${fields}</div>` : "";
  return `<form id="record-form"${tabbed || scrollable ? ' class="record-form--scrollable"' : ""}${tabbed ? " novalidate" : ""}>
    <header class="dialog-header"><h2 id="modal-title">${html(title)}</h2>
      <button type="button" class="icon-button" data-close aria-label="Fechar">${icon("close")}</button>
    </header>
    ${tabs}
    <div class="dialog-body">
      ${description ? `<p class="dialog-description">${html(description)}</p>` : ""}
      ${content}
    </div>
    <footer class="dialog-footer"><button type="button" class="button secondary" data-close>Cancelar</button>
      <button class="button ${destructive ? "danger" : "primary"}" type="submit">${html(submitLabel)}</button>
    </footer></form>`;
}

function personaFieldName(kind: PersonaKind, key: string): string {
  return "persona-" + kind + "-" + key;
}

function personaInputs(kind: PersonaKind, profile?: PersonaProfile): string {
  return Object.entries(personaFields[kind])
    .map(([key, label]) => notes(label, personaFieldName(kind, key), profile?.[key])).join("");
}

export function contactFields(contact?: Partial<Contact>, persona?: Persona): FormTab[] {
  return [
    { label: "Contato", fields: [
      '<div class="full">' + field("Nome da empresa", "company", contact?.company, "text", true) + '</div>',
      field("E-mail", "email", contact?.email, "email"),
      field("Telefone", "phone", formatClientPhone(contact?.phone ?? ""), "tel", false,
        ' autocomplete="tel" placeholder="(91) 99999-9999" data-client-phone'),
      select("Relacionamento", "status", contactStatuses, contact?.status ?? "Prospect"),
      notes("Nota", "notes", contact?.notes, false, 5),
    ].join("") },
    { label: "Informações", fields: [
      field("Segmento", "segment", contact?.segment),
      select("Porte", "size", sizes, contact?.size, true),
      notes("Função (o que vende)", "products", contact?.products),
      select("Presença digital", "digitalPresence", digitalPresences, contact?.digitalPresence, true),
    ].join("") },
    { label: "Abordagem", fields: [
      notes("Dificuldade", "difficulties", contact?.difficulties),
      personaInputs("store", persona?.store),
      personaInputs("owner", persona?.owner),
      notes("Necessidades", "needs", contact?.needs),
    ].join("") },
  ];
}

export function scheduleContactFields(date: string): string {
  return field("Próximo contato", "nextContact", date, "date", true);
}

export function conversationFields(item: Conversation | undefined, nextContact: string): string {
  return [
    select("Canal", "channel", channels, item?.channel),
    field("Data da interação", "date", item?.date ?? localDate(), "date", true, ` max="${localDate()}"`),
    notes("Mensagem enviada ou anotação", "message", item?.message),
    notes("Mensagem recebida", "reply", item?.reply),
    field("Data da mensagem recebida (se diferente)", "replyDate", item?.replyDate, "date", false, ` max="${localDate()}"`),
    notes("Objeções", "objections", item?.objections),
    notes("Interesses demonstrados", "interests", item?.interests),
    select("Sinal de intenção", "signal", signals, item?.signal),
    item ? "" : field("Próximo contato", "nextContact", nextContact, "date"),
  ].join("");
}

export const chatMessageTypes = ["Mensagem enviada", "Resposta recebida"] as const;

export function chatMessageFields(item: Conversation): string {
  const now = localDateTime();
  const received = Boolean(item.reply);
  const time = interactionTime(item);
  const initial = interactionDate(item) + "T" + time;
  const limits = time.length > 5 ? ` max="${now}:59" step="1"` : ` max="${now}"`;
  return [
    select("Tipo de mensagem", "direction", chatMessageTypes, chatMessageTypes[received ? 1 : 0]),
    select("Canal", "channel", channels.filter((channel) => channel !== "Observação"), item.channel),
    '<div class="full">' + field("Data e horário", "timestamp", initial, "datetime-local", true, limits) + '</div>',
    notes("Mensagem", "chatMessage", item.reply || item.message, true),
  ].join("");
}

export function noReplyFields(day: string): string {
  return field("Dia sem resposta", "date", day || localDate(), "date", true, ` max="${localDate()}"`);
}

function clientOptions(contacts: Contact[], active: string): string {
  return contacts.map((client) =>
    `<option value="${html(client.id)}"${client.id === active ? " selected" : ""}>${html(clientLabel(client))}</option>`).join("");
}

export function opportunityFields(contacts: Contact[], item?: Opportunity, initialStage: Stage = stages[0]): string {
  return [
    `<label class="form-field"><span>Cliente</span><select name="contactId" required>
      <option value="">Selecione</option>${clientOptions(contacts, item?.contactId ?? "")}</select></label>`,
    select("Etapa", "stage", stages, item?.stage ?? initialStage),
    field("Serviço ou oportunidade", "title", item?.title, "text", true),
    notes("Escopo e observações", "notes", item?.notes),
  ].join("");
}

export function clientPicker(contacts: Contact[], active: string): string {
  return `<label class="form-field client-picker"><span>Cliente</span><select data-client>
    ${clientOptions(contacts, active)}</select></label>`;
}

export function trainingFields(contacts: Contact[], item: TrainingExample): string {
  const now = localDate();
  return [
    `<label class="form-field"><span>Cliente vinculado</span><select name="contactId">
      <option value="">Sem vínculo</option>${clientOptions(contacts, item.contactId)}</select></label>`,
    select("Canal", "channel", channels, item.channel),
    field("Título", "title", item.title, "text", true),
    field("Data da conversa", "date", item.date ?? now, "date", true, ` max="${now}"`),
    notes("Mensagem ou contexto", "message", item.message),
    notes("Resposta do cliente", "reply", item.reply),
    field("Data da resposta (se diferente)", "replyDate", item.replyDate, "date", false, ` max="${now}"`),
    notes("Objeções", "objections", item.objections),
    notes("Interesses demonstrados", "interests", item.interests),
    select("Resultado observado", "outcome", outcomes, item.outcome),
    field("Data do resultado", "outcomeDate", item.outcomeDate, "date", false, ` max="${now}"`),
    notes("Notas sobre o resultado", "notes", item.notes),
    item.context ? `<details class="draft-context full"><summary>Contexto registrado para avaliação futura</summary>
      <p>${item.context.history.length} interações · ${item.context.negotiation.length} etapas anteriores ao desfecho</p>
      <p>${html(Object.values(item.context.company).filter(Boolean).join(" · "))}</p>
      <p>${html(Object.values(item.context.owner).filter(Boolean).join(" · "))}</p>
      </details>` : "",
  ].join("");
}

export function formValue(form: FormData, field: string): string {
  return String(form.get(field) ?? "").trim();
}

export function readContactFields(form: FormData, previous?: Partial<Contact>): Omit<Contact, "id"> {
  const value = (key: keyof Omit<Contact, "id">) => form.has(key) ? formValue(form, key) : previous?.[key] ?? "";
  const company = value("company");
  const previousName = previous?.name !== previous?.company ? previous?.name : "";
  const previousPhone = previous?.phone ?? "";
  const phone = value("phone");
  return {
    name: formValue(form, "name") || previousName || company,
    company, role: value("role"), email: value("email"),
    phone: phone === formatClientPhone(previousPhone) ? previousPhone : phone,
    location: value("location"), notes: value("notes"), segment: value("segment"),
    products: value("products"), audience: value("audience"), size: value("size"), digitalPresence: value("digitalPresence"),
    status: value("status"), nextContact: value("nextContact"),
    interests: value("interests"), goals: value("goals"), needs: value("needs"), difficulties: value("difficulties"),
  };
}

export function readContactPersona(form: FormData, id: string, previous?: Persona): Persona {
  const readProfile = (kind: PersonaKind): PersonaProfile => {
    const profile: PersonaProfile = { ...previous?.[kind] };
    for (const key of Object.keys(personaFields[kind])) {
      const name = personaFieldName(kind, key);
      if (form.has(name)) profile[key] = formValue(form, name);
    }
    return profile;
  };
  return { id, store: readProfile("store"), owner: readProfile("owner") };
}

function discussion(form: FormData, id: string, contactId: string) {
  const value = (key: string) => formValue(form, key);
  return {
    id, contactId, channel: value("channel"), date: value("date"), message: value("message"),
    reply: value("reply"), replyDate: value("reply") ? value("replyDate") : "",
    objections: value("objections"), interests: value("interests"),
  };
}

export function readConversation(form: FormData, id: string, contactId: string): Conversation {
  return { ...discussion(form, id, contactId), signal: formValue(form, "signal") };
}

export function readChatMessage(form: FormData, id: string, contactId: string, previous?: Conversation): Conversation {
  const [date = "", time = ""] = formValue(form, "timestamp").split("T");
  const received = formValue(form, "direction") === chatMessageTypes[1];
  const text = formValue(form, "chatMessage");
  return {
    id, contactId, date, channel: formValue(form, "channel"),
    message: received ? "" : text, reply: received ? text : "", replyDate: received ? date : "",
    ...(received ? { replyTime: time } : { time }),
    objections: previous?.objections ?? "", interests: previous?.interests ?? "", signal: previous?.signal ?? signals[0],
  };
}

export function readExample(form: FormData, id: string, sourceId: string): TrainingExample {
  const outcome = formValue(form, "outcome");
  return {
    ...discussion(form, id, formValue(form, "contactId")), sourceId, title: formValue(form, "title"),
    outcome, outcomeDate: outcome === outcomes[0] ? "" : formValue(form, "outcomeDate"), notes: formValue(form, "notes"),
  };
}
