import { parseAgentCommand } from "./agent";
import { contactImportDialog, mountContactImport } from "./contact-import";
import { conversationImportDialog, mountConversationImport } from "./conversation-import";
import { conversationClientRows, conversationView } from "./conversation-view";
import { dashboard, resultsChart, type ResultsPeriod } from "./dashboard";
import {
  chatMessageFields, chatMessageTypes, contactFields, conversationFields, deleteAcrossPhoneSeparator,
  formValue, maskClientPhone, modal, noReplyFields,
  opportunityFields, readChatMessage, readContactFields, readContactPersona, readConversation, readExample,
  scheduleContactFields, trainingFields,
} from "./forms";
import { api, CrmError, query, recordPath, type Page } from "./api";
import { recoveryBatches } from "./legacy-recovery";
import { clientPath, listClients, loadView, profilePath, read, type Facets, type Identity, type Profile, type Search, type WorkspaceData } from "./workspace-api";
import { clientLabel, dateLabel, interactionDate, localDate, localDateTime, outcomes, searchable, stages,
  type Contact, type Conversation, type Opportunity, type Stage, type TrainingExample } from "./model";
import { newId, readLegacyData } from "./store";
import { html, icon } from "./ui";
import {
  assistantView, clientDetail, clientList, clientRows, estimatesView, evaluationFeedback, href,
  navigation, pipelineRows, pipelineView, searchResults,
  type Filters, type MessageEvaluation, type View,
} from "./views";

type Route = { view: View; id: string };
type Commit = (form: FormData) => Promise<string | undefined>;
type RefreshMode = "full" | "results" | "directory" | "sales";
type CsvRow = { line: number; value: object };
type ImportReport = { valid: number; duplicates: number; invalid: number; inserted: number;
  rows: { line: number; status: string; reason?: string }[] };
type LegacyReport = { counts: Record<string, { accepted: number; skipped: number; conflicts: number }>;
  issues: { collection: string; localId?: string; reason: string }[]; completed: boolean };

const deletionLabels = { contacts: "cliente", conversations: "conversa", opportunities: "oportunidade" };

function element<T extends HTMLElement>(selector: string): T {
  const match = document.querySelector<T>(selector);
  if (!match) throw new Error("Elemento do CRM indisponível: " + selector);
  return match;
}

function currentRoute(): Route {
  const [section, encodedId] = window.location.hash.slice(1).split("/");
  const view = section === "personas" || (section === "analise" && encodedId)
    ? "contatos"
    : navigation.find((item) => item.id === section)?.id ?? "dashboard";
  try {
    return { view, id: encodedId ? decodeURIComponent(encodedId) : "" };
  } catch {
    return { view, id: "" };
  }
}

function emptyFilters(): Filters {
  return { query: "", segment: "", status: "", page: 1 };
}

export function initializeCrm(): void {
  const main = element<HTMLElement>("#main");
  const dialog = element<HTMLDialogElement>("#record-dialog");
  const search = element<HTMLDialogElement>("#search-dialog");
  const searchInput = element<HTMLInputElement>("#global-search");
  const searchContent = element<HTMLElement>("#global-results");
  const drawer = element<HTMLElement>("#sidebar");
  const menu = element<HTMLButtonElement>("[data-menu]");
  const quickCreate = element<HTMLDetailsElement>("#quick-create-menu");
  const createTrigger = element<HTMLElement>("#quick-create-menu > summary");
  const scrim = element<HTMLButtonElement>("[data-scrim]");
  const toast = element<HTMLElement>("#toast");
  const agentPanel = element<HTMLElement>("#agent-panel");
  const agentToggle = element<HTMLButtonElement>("#agent-toggle");
  const agentInput = element<HTMLInputElement>("#agent-input");
  const agentResponse = element<HTMLElement>("#agent-response");
  let data: WorkspaceData = { contacts: [], remote: {} };
  let requests: AbortController | undefined;
  let searches: AbortController | undefined;
  let retryMode: RefreshMode = "full";
  const busyForms = new WeakSet<HTMLFormElement>();
  const movingOpportunities = new Set<string>();
  const mutationKeys = new WeakMap<HTMLFormElement, { request: string; key: string }>();
  const clientsFilter = emptyFilters();
  const pipelineFilter = emptyFilters();
  const chatFilters = { query: "", date: "" };
  const evaluations = new Map<string, MessageEvaluation>();
  let resultsPeriod: ResultsPeriod = "day";
  let clientDetailTab: string | undefined;
  let route = currentRoute();
  let renderedRoute: Route | undefined;
  let activeClientId = route.view === "treinamento" ? "" : route.id;
  let focusClientPicker = false;
  let commit: Commit | undefined;
  let toastTimer: number | undefined;
  let modalOrigin: HTMLElement | null = null;
  let dragged = "";

  function selectedClient() {
    const client = data.contacts.find(({ id }) => id === (route.id || activeClientId));
    if (client) return client;
    return data.contacts[0];
  }

  function currentFilters(): Filters {
    return route.view === "funil" ? pipelineFilter : clientsFilter;
  }

  function render(): void {
    const label = navigation.find((item) => item.id === route.view)?.label ?? "Visão geral";
    const detail = route.view === "contatos" && route.id ? data.contacts.find(({ id }) => id === route.id) : undefined;
    document.title = (detail?.name || label) + " | RCRM";
    document.querySelectorAll<HTMLAnchorElement>("[data-nav]").forEach((link) => {
      if (link.dataset.nav === route.view) link.setAttribute("aria-current", detail ? "location" : "page");
      else link.removeAttribute("aria-current");
    });

    const boardScroll = main.querySelector(".pipeline-board")?.scrollLeft ?? 0;
    switch (route.view) {
      case "dashboard": main.innerHTML = dashboard(data, resultsPeriod); break;
      case "contatos":
        main.innerHTML = route.id ? clientDetail(data, detail, clientDetailTab) : clientList(data, clientsFilter);
        break;
      case "funil":
        main.innerHTML = pipelineView(data, pipelineFilter);
        main.querySelector(".pipeline-board")?.scrollTo({ left: boardScroll });
        break;
      case "conversas": {
        const scroll = main.querySelector("[data-chat-clients]")?.scrollTop ?? 0;
        const composer = main.querySelector<HTMLFormElement>("#chat-composer");
        const draft = composer?.querySelector<HTMLTextAreaElement>("textarea")?.value;
        main.innerHTML = conversationView(data, route.id, chatFilters);
        if (composer && draft && composer.dataset.contactId === route.id) {
          setChatSendOptions(composer, false);
          composer.querySelector<HTMLInputElement>('input[name="timestamp"]')?.setCustomValidity("");
          main.querySelector("#chat-composer")?.replaceWith(composer);
        }
        main.querySelector("[data-chat-clients]")?.scrollTo({ top: scroll });
        const history = main.querySelector("[data-chat-history]");
        if (history && !chatFilters.date) history.scrollTop = history.scrollHeight;
        break;
      }
      case "assistente": {
        const client = selectedClient();
        main.innerHTML = assistantView(data, client, client ? evaluations.get(client.id) : undefined);
        break;
      }
      case "treinamento": main.innerHTML = estimatesView(data); break;
    }
  }

  function renderResults(): void {
    const results = main.querySelector<HTMLElement>("[data-results]");
    if (!results) return;
    const scrollTarget = ".table-scroll, .pipeline-board";
    const scroll = results.querySelector(scrollTarget)?.scrollLeft ?? 0;
    results.innerHTML = route.view === "funil" ? pipelineRows(data) : clientRows(data);
    results.querySelector(scrollTarget)?.scrollTo({ left: scroll });
  }

  async function refresh(mode: RefreshMode = "full"): Promise<void> {
    requests?.abort();
    const controller = new AbortController();
    requests = controller;
    const current = route;
    const linkSection = navigation.find((item) => item.id === current.view)?.label ?? "Visão geral";
    if (mode === "full") {
      document.querySelectorAll<HTMLElement>("[data-nav]").forEach((link) => {
        if (link.dataset.nav === current.view) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });
      main.setAttribute("aria-busy", "true");
      if (renderedRoute?.view !== current.view || renderedRoute.id !== current.id) {
        const loading = document.createElement("p");
        loading.className = "panel profile-body";
        loading.setAttribute("role", "status");
        loading.setAttribute("data-view-loading", "");
        loading.textContent = "Carregando " + linkSection.toLocaleLowerCase("pt-BR") + "…";
        main.replaceChildren(loading);
      }
    }
    let errorBox = main.querySelector<HTMLElement>("[data-read-error]");
    errorBox?.remove();
    try {
      const filters = currentFilters();
      const loaded = await loadView(current, { ...filters }, { ...chatFilters }, resultsPeriod, activeClientId, controller.signal);
      if (controller.signal.aborted) return;
      const page = loaded.remote?.clientPage;
      if (page && page.page > 1 && !page.items.length) {
        filters.page = Math.max(1, Math.ceil(page.total / page.pageSize));
        await refresh(mode);
        return;
      }
      data = loaded;
      if (mode === "results" && main.querySelector("[data-results]")) renderResults();
      else if (mode === "directory" && main.querySelector("[data-chat-clients]")) {
        element<HTMLElement>("[data-chat-clients]").innerHTML = conversationClientRows(data, current.id);
      } else if (mode === "sales" && main.querySelector("[data-sales-chart]")) {
        element<HTMLElement>("[data-sales-chart]").innerHTML = resultsChart(data.remote.metrics?.buckets, resultsPeriod);
      } else {
        render();
        renderedRoute = current;
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      retryMode = mode;
      main.querySelector("[data-view-loading]")?.remove();
      errorBox = document.createElement("div");
      errorBox.className = "panel profile-body";
      errorBox.setAttribute("data-read-error", "");
      errorBox.setAttribute("role", "alert");
      errorBox.innerHTML = "<strong>" + html(linkSection) + "</strong><p>" + html(messageFor(error)) +
        '</p><button type="button" class="button secondary" data-action="retry-read">Tentar novamente</button>';
      main.prepend(errorBox);
    } finally {
      if (requests === controller) main.removeAttribute("aria-busy");
    }
  }

  async function filterChatDate(input: HTMLInputElement): Promise<void> {
    if (!input.reportValidity() || !route.id) return;
    chatFilters.date = input.value;
    await refresh();
    main.querySelector<HTMLInputElement>("[data-chat-date]")?.focus({ preventScroll: true });
  }

  function messageFor(error: unknown): string {
    return error instanceof CrmError ? error.message : "Não foi possível concluir a operação.";
  }

  function safe(operation: Promise<unknown>): void {
    void operation.catch((error) => notify(messageFor(error), false));
  }

  function post<T>(path: string, body: object, form = dialog.querySelector<HTMLFormElement>("#record-form") ?? undefined) {
    const request = path + JSON.stringify(body);
    const previous = form && mutationKeys.get(form);
    const key = previous?.request === request ? previous.key : newId();
    if (form) mutationKeys.set(form, { request, key });
    return api<T>(path, { method: "POST", body, key });
  }

  function patch<T>(path: string, revision: string, body: object) {
    return api<T>(path, { method: "PATCH", revision, body });
  }

  function drawerOpen(open: boolean): void {
    drawer.classList.toggle("sidebar-open", open);
    menu.setAttribute("aria-expanded", String(open));
    scrim.hidden = !open;
    if (open) drawer.querySelector<HTMLElement>("[aria-current]")?.focus();
  }

  function notify(message: string, saved = true): void {
    toast.classList.add("toast-visible");
    toast.innerHTML = icon(saved ? "check" : "note") + "<span>" + html(message) + "</span>";
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("toast-visible"), 5000);
  }

  function openModal(markup: string, handler: Commit, destructive = false): void {
    if (search.open) search.close();
    if (!agentPanel.hidden) toggleAgent(false);
    modalOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    commit = handler;
    dialog.innerHTML = markup;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>(destructive ? ".dialog-footer [data-close]" : "input, select, textarea")?.focus();
  }

  async function editContact(id: string, company = ""): Promise<void> {
    const source = id ? await api<Profile>(profilePath(id)) : undefined;
    const record = source?.data.contact;
    const initial: Partial<Contact> = record ?? { company };
    const persona = source?.data.persona ?? undefined;
    openModal(modal(record ? "Editar cliente" : "Novo cliente", contactFields(initial, persona)), async (form) => {
      const { id: _id, ...profile } = readContactPersona(form, "", persona);
      const payload = { contact: readContactFields(form, initial), persona: profile };
      if (source) await patch(profilePath(id), source.revision, payload);
      else await post("client-profiles", payload);
      return record ? "Cliente atualizado." : "Cliente cadastrado.";
    });
  }

  function csvCommit(path: string, form: HTMLFormElement, collect: () => CsvRow[]): Commit {
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const initial = submit?.textContent ?? "Importar";
    const output = document.createElement("div");
    output.setAttribute("aria-live", "polite");
    form.querySelector(".dialog-body")?.append(output);
    let checked = "";
    form.addEventListener("change", () => { checked = ""; output.replaceChildren(); if (submit) submit.textContent = initial; });
    return async () => {
      const rows = collect();
      if (!rows.length) return;
      const serialized = JSON.stringify(rows);
      if (checked !== serialized) {
        const result = await api<ImportReport>(query(path, { mode: "preview" }), { method: "POST", body: { rows } });
        if (serialized !== JSON.stringify(collect())) return;
        const { valid, duplicates, invalid } = result.data;
        output.innerHTML = "<p><strong>Prévia do servidor</strong> · " + valid + " válidos · " + duplicates +
          " duplicados · " + invalid + " inválidos</p>" + result.data.rows.filter((row) => row.reason)
            .map((row) => "<p>Linha " + row.line + " · " + html(row.reason ?? "") + "</p>").join("");
        if (valid) {
          checked = serialized;
          if (submit) submit.textContent = "Confirmar importação";
        }
        return;
      }
      const { data: report } = await post<ImportReport>(query(path, { mode: "commit" }), { rows }, form);
      if (route.view === "conversas") chatFilters.date = "";
      if (route.view === "contatos") Object.assign(clientsFilter, emptyFilters(), { pending: false });
      return report.inserted + " importados · " + report.duplicates + " duplicados · " + report.invalid + " inválidos.";
    };
  }

  function importContacts(): void {
    openModal(contactImportDialog(), async () => undefined);
    const form = element<HTMLFormElement>("#record-form");
    const collect = mountContactImport(form, () => []);
    commit = csvCommit("clients/imports", form, () => collect().map(({ line, contact, persona }) =>
      ({ line, value: { contact, ...(persona ? { persona } : {}) } })));
  }

  async function editOpportunity(id = "", initialStage?: Stage): Promise<void> {
    const [clients, source] = await Promise.all([listClients(), id ? api<Opportunity>(recordPath("opportunities", id)) : undefined]);
    if (!clients.length) return notify("Cadastre um cliente para criar uma oportunidade.", false);
    const record = source?.data;
    openModal(modal(record ? "Editar oportunidade" : "Nova oportunidade",
      opportunityFields(clients, record, initialStage)), async (form) => {
      const stage = stages.find((item) => item === formValue(form, "stage")) ?? stages[0];
      const fields = { contactId: formValue(form, "contactId"), title: formValue(form, "title"), notes: formValue(form, "notes"), stage };
      if (source) await patch(recordPath("opportunities", id), source.revision, fields);
      else await post("opportunities", fields);
      return record ? "Oportunidade atualizada." : "Oportunidade cadastrada.";
    });
  }

  async function updateStage(id: string, value: string, focus: boolean): Promise<void> {
    const stage = stages.find((item) => item === value);
    const record = data.remote?.deals?.find((item) => item.id === id);
    if (!stage || !record || record.stage === stage || movingOpportunities.has(id)) return;
    movingOpportunities.add(id);
    const selector = Array.from(main.querySelectorAll<HTMLSelectElement>("[data-move-opportunity]"))
      .find((item) => item.dataset.moveOpportunity === id);
    if (selector) selector.disabled = true;
    try {
      await patch(recordPath("opportunities", id), record.revision, { stage });
      notify("Oportunidade movida para " + stage + ".");
    } finally {
      try {
        await refresh(route.view === "funil" ? "results" : "full");
        if (focus) Array.from(main.querySelectorAll<HTMLSelectElement>("[data-move-opportunity]"))
          .find((item) => item.dataset.moveOpportunity === id)?.focus();
      } finally {
        movingOpportunities.delete(id);
        if (selector?.isConnected) selector.disabled = false;
      }
    }
  }

  async function editConversation(id: string, editing: boolean): Promise<void> {
    const source = editing ? await api<Conversation>(recordPath("conversations", id)) : undefined;
    const record = source?.data;
    const { contact: client } = await read<Profile>(profilePath(record?.contactId ?? id));
    const time = record?.reply ? record.replyTime : record?.time;
    if (route.view === "conversas" && record && source && time && record.channel !== "Observação" && !(record.message && record.reply)) {
      openModal(modal("Editar mensagem", chatMessageFields(record), { description: client.name + " · Registro manual" }), async (form) => {
        return storeChatMessage(readChatMessage(form, record.id, client.id, record), source.revision);
      });
      return;
    }
    const description = record ? "" : "Atualize a data do próximo contato ou deixe o campo vazio para retirar o lembrete.";
    openModal(modal(record ? "Editar conversa" : "Registrar conversa", conversationFields(record, client.nextContact), { description }), async (form) => {
      const updated = readConversation(form, record?.id ?? "", client.id);
      if (record?.time && updated.message && record.date === updated.date) updated.time = record.time;
      if (record?.replyTime && updated.reply && interactionDate(record) === interactionDate(updated)) updated.replyTime = record.replyTime;
      const { id: _id, contactId: _contactId, ...fields } = updated;
      if (source) await patch(recordPath("conversations", id), source.revision, fields);
      else await post(clientPath(client.id) + "/conversations", { record: fields, nextContact: formValue(form, "nextContact") });
      return record ? "Conversa atualizada." : "Conversa registrada.";
    });
  }

  async function storeChatMessage(record: Conversation, revision?: string, form?: HTMLFormElement): Promise<string> {
    const { id, contactId, ...fields } = record;
    const result = revision ? await patch(recordPath("conversations", id), revision, fields)
      : await post(clientPath(contactId) + "/conversations", { record: fields }, form);
    if (route.view === "conversas" && route.id === contactId && chatFilters.date) chatFilters.date = record.date;
    const message = revision ? "Mensagem atualizada." : "Mensagem registrada.";
    return result.removed ? message + " A marcação de sem resposta deste dia foi removida." : message;
  }

  function setChatSendOptions(form: HTMLFormElement, open: boolean): void {
    const trigger = form.querySelector<HTMLButtonElement>("[data-chat-send]");
    const choices = form.querySelector<HTMLElement>("#chat-send-options");
    if (!trigger || !choices) return;
    choices.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    if (open) choices.querySelector<HTMLButtonElement>("button")?.focus();
  }

  async function submitChatComposer(form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> {
    if (busyForms.has(form)) return;
    const message = form.querySelector<HTMLTextAreaElement>('textarea[name="chatMessage"]');
    const timestamp = form.querySelector<HTMLInputElement>('input[name="timestamp"]');
    const choices = form.querySelector<HTMLElement>("#chat-send-options");
    const contactId = form.dataset.contactId;
    if (!message || !timestamp || !choices || !contactId || route.view !== "conversas" || route.id !== contactId) return;
    if (!message.value.trim()) {
      setChatSendOptions(form, false);
      message.setCustomValidity("Digite a mensagem antes de continuar.");
      message.reportValidity();
      return;
    }
    if (timestamp.value > localDateTime()) {
      setChatSendOptions(form, false);
      timestamp.setCustomValidity("A data e o horário da mensagem não podem estar no futuro.");
      timestamp.reportValidity();
      return;
    }
    if (choices.hidden || !(submitter instanceof HTMLButtonElement) || !choices.contains(submitter)) {
      setChatSendOptions(form, choices.hidden);
      return;
    }
    const values = new FormData(form);
    values.set("direction", chatMessageTypes[submitter.value === "received" ? 1 : 0]);
    values.set("channel", "WhatsApp");
    busyForms.add(form);
    try {
      const feedback = await storeChatMessage(readChatMessage(values, "", contactId), undefined, form);
      form.reset();
      mutationKeys.delete(form);
      if (route.view === "conversas" && route.id === contactId) {
        await refresh();
        main.querySelector<HTMLTextAreaElement>("#chat-composer textarea")?.focus({ preventScroll: true });
      }
      notify(feedback);
    } finally {
      busyForms.delete(form);
    }
  }

  function importConversations(contactId: string): void {
    const client = data.contacts.find(({ id }) => id === contactId);
    if (!client) return;
    openModal(conversationImportDialog(client), async () => undefined);
    const form = element<HTMLFormElement>("#record-form");
    const collect = mountConversationImport(form, contactId);
    commit = csvCommit(clientPath(contactId) + "/conversation-imports", form, () => collect().map((item) => ({
      line: item.line,
      value: { date: item.date, time: (item.reply ? item.replyTime : item.time) ?? "",
        kind: item.reply ? "received" : "sent", text: item.reply || item.message, channel: item.channel },
    })));
  }

  function markNoReply(contactId: string): void {
    const client = data.contacts.find(({ id }) => id === contactId);
    if (!client) return;
    openModal(modal("Marcar sem resposta", noReplyFields(chatFilters.date), { description: client.name }), async (form) => {
      const date = formValue(form, "date");
      await post(clientPath(contactId) + "/no-reply-days", { date });
      if (chatFilters.date) chatFilters.date = date;
      return "Dia marcado como sem resposta.";
    });
  }

  function deleteNoReply(date: string): void {
    const contactId = route.id;
    const revision = data.remote?.events?.items.find((event) => event.kind === "no-reply" && event.date === date)?.revision;
    if (!contactId || !revision) return;
    openModal(modal("Remover marcação de sem resposta", "", {
      description: "A marcação de " + dateLabel(date) + " será removida do histórico.", destructive: true, submitLabel: "Remover",
    }), async () => {
      await api(clientPath(contactId) + "/no-reply-days/" + encodeURIComponent(date), { method: "DELETE", revision });
      return "Marcação removida.";
    }, true);
  }

  async function captureOpportunity(id: string): Promise<void> {
    const [clients, { existingId, draft }] = await Promise.all([
      listClients(),
      read<{ existingId: string | null; draft: TrainingExample }>(recordPath("opportunities", id) + "/example-draft"),
    ]);
    if (existingId) {
      const { data: example, revision } = await api<TrainingExample>(recordPath("examples", existingId));
      openExample(clients, example, { id: existingId, revision });
    } else {
      openExample(clients, draft);
    }
  }

  async function editExample(id: string): Promise<void> {
    const [clients, { data: example, revision }] = await Promise.all([
      listClients(), api<TrainingExample>(recordPath("examples", id)),
    ]);
    openExample(clients, example, { id, revision });
  }

  function openExample(clients: Contact[], basis: TrainingExample, existing?: { id: string; revision: string }): void {
    openModal(modal(existing ? "Editar exemplo" : "Novo exemplo", trainingFields(clients, basis)), async (form) => {
      const { id: _id, context: _context, ...fields } = readExample(form, existing?.id ?? "", basis.sourceId ?? "");
      if (basis.contactId === fields.contactId) fields.opportunityId = basis.opportunityId ?? "";
      else { fields.sourceId = ""; fields.opportunityId = ""; }
      if (existing) await patch(recordPath("examples", existing.id), existing.revision, fields);
      else await post("examples", fields);
      return existing ? "Exemplo atualizado." : "Exemplo cadastrado.";
    });
  }

  async function confirmDelete(collection: keyof typeof deletionLabels, id: string): Promise<void> {
    const client = collection === "contacts";
    const path = client ? clientPath(id) : recordPath(collection, id);
    const { data: item, revision } = await api<Profile & Partial<Conversation>>(client ? profilePath(id) : path);
    const description = client
      ? clientLabel(item.contact) + ". A exclusão remove dados de abordagem, conversas e oportunidades e aplica a política de retenção dos exemplos."
      : collection === "conversations" && item.reply && item.message
        ? "Este registro contém uma mensagem enviada e uma resposta. Ambas serão excluídas do histórico."
        : "A exclusão deste registro é permanente.";
    openModal(modal("Excluir " + deletionLabels[collection], "", { description, destructive: true }), async () => {
      await api(path, { method: "DELETE", revision });
      if (client) {
        evaluations.delete(id);
        if (activeClientId === id) activeClientId = "";
        if (route.id === id) navigate("contatos");
      }
      return "Registro excluído.";
    }, true);
  }

  async function restoreLegacy(): Promise<void> {
    const source = readLegacyData();
    if (!source) return notify("Nenhum registro antigo encontrado neste navegador.", false);
    const account = document.querySelector<HTMLElement>("[data-profile-email]")?.textContent?.trim();
    if (!account) return notify("Não foi possível identificar a conta de destino.", false);
    let batches: ReturnType<typeof recoveryBatches>;
    try { batches = recoveryBatches(source.data); }
    catch (error) { return notify(error instanceof Error ? error.message : messageFor(error), false); }
    if (!batches.length) return notify("Nenhum registro antigo encontrado neste navegador.", false);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(source.data)));
    const importId = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const payloads = batches.map((data, index) => ({ sourceVersion: source.version, importId: importId + "-b1-" + index, data }));
    let previewed = false;
    let finished = false;
    openModal(modal("Recuperar dados locais", '<div data-legacy-report aria-live="polite"></div>', {
      description: "Confira os registros antes de importar para " + account + ".", submitLabel: "Gerar prévia",
    }), async () => {
      const form = element<HTMLFormElement>("#record-form");
      const output = element<HTMLElement>("[data-legacy-report]");
      const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (finished) return "Recuperação concluída.";
      const reports: LegacyReport[] = [];
      for (const [index, payload] of payloads.entries()) {
        const mode = previewed ? "commit" : "preview";
        output.textContent = (previewed ? "Confirmando" : "Verificando") + " lote " + (index + 1) + " de " + payloads.length + "…";
        const { data: report } = await api<LegacyReport>("legacy-imports?mode=" + mode, {
          method: "POST", body: payload, key: previewed ? newId() : undefined,
        });
        reports.push(report);
      }
      const totals = reports.flatMap(({ counts }) => Object.values(counts)).reduce((a, b) => ({
        accepted: a.accepted + b.accepted, skipped: a.skipped + b.skipped, conflicts: a.conflicts + b.conflicts,
      }), { accepted: 0, skipped: 0, conflicts: 0 });
      output.innerHTML = "<p>" + totals.accepted + (previewed ? " recuperados" : " aceitos") + " · " + totals.skipped + " ignorados · " + totals.conflicts +
        " conflitos</p>" + reports.flatMap(({ issues }) => issues).map((issue) =>
        "<p>" + html([issue.collection, issue.localId, issue.reason].filter(Boolean).join(" · ")) + "</p>").join("");
      finished = reports.every(({ completed }) => completed);
      if (finished) {
        if (submit) submit.textContent = "Concluir";
        await refresh();
      } else if (reports.some(({ completed, counts }) => !completed && Object.values(counts).some(({ accepted }) => accepted > 0))) {
        previewed = true;
        if (submit) submit.textContent = "Confirmar recuperação";
      }
    });
  }

  function openSearch(): void {
    if (dialog.open || search.open) return;
    searchInput.value = "";
    searchContent.innerHTML = searchResults();
    search.showModal();
    searchInput.focus();
  }

  function navigate(view: View, id = ""): void {
    const next = href(view, id);
    if (window.location.hash === next) return;
    window.location.hash = next;
  }

  function toggleAgent(open: boolean): void {
    agentPanel.hidden = !open;
    agentToggle.setAttribute("aria-expanded", String(open));
    (open ? agentInput : agentToggle).focus();
  }

  function prefillAgentForm(fields: Record<string, string>): void {
    for (const [name, value] of Object.entries(fields)) {
      const input = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="' + name + '"]');
      if (input) input.value = value;
    }
  }

  async function runAgent(input: string): Promise<void> {
    const command = parseAgentCommand(input);
    const respond = (message: string) => { agentResponse.textContent = message; };
    if (command.kind === "help") {
      respond("Experimente um dos comandos listados abaixo.");
      return;
    }
    if (command.kind === "navigate") {
      toggleAgent(false);
      if (window.location.hash === href(command.view)) main.focus();
      else navigate(command.view);
      return;
    }
    if (command.kind === "filter" || command.kind === "pending") {
      const filters = emptyFilters();
      if (command.kind === "pending") filters.pending = true;
      else if (command.field === "query") filters.query = command.value;
      else {
        const field = command.field;
        const facets = await read<Facets>("clients/facets");
        const value = (field === "segment" ? facets.segments : facets.statuses).find((label) => searchable(label) === searchable(command.value));
        if (!value) {
          respond("Esse valor de filtro não aparece nos clientes cadastrados.");
          return;
        }
        filters[field] = value;
      }
      Object.assign(clientsFilter, filters, { pending: filters.pending ?? false });
      toggleAgent(false);
      if (window.location.hash === "#contatos") await routeChanged();
      else navigate("contatos");
      return;
    }
    if (command.kind === "create") {
      await editContact("", command.company || command.name);
      return;
    }
    if (!("query" in command)) return;
    const { items: candidates, total } = await read<{ items: Identity[]; total: number }>(
      query("clients/resolve", { q: command.query, scope: command.kind === "find" ? "all" : "identity" }));
    const client = candidates[0];
    if (!client) {
      respond("Nenhum cliente correspondente. Tente buscar pelo nome ou pela empresa.");
      return;
    }
    if (command.kind === "find" || total > 1) {
      agentResponse.innerHTML = "<p>" + (command.kind === "find" ? "Clientes encontrados" : "Use o nome completo para indicar um cliente") +
        '</p><ul class="insight-list agent-results">' + candidates.slice(0, 8).map((match) =>
          '<li><a class="text-link" href="' + href("contatos", match.id) + '">' + html(clientLabel(match)) + "</a></li>").join("") + "</ul>";
      return;
    }
    switch (command.kind) {
      case "history": {
        const { items: history, total: interactions } = await read<Page<Conversation>>(query(clientPath(client.id) + "/conversations", { pageSize: 3 }));
        agentResponse.innerHTML = "<p>" + html(client.name) + " · " + interactions + " interações</p>" +
          (history.length ? '<ul class="insight-list agent-results">' + history.slice(0, 3).map((item) =>
            "<li><strong>" + html(item.channel + " · " + dateLabel(interactionDate(item))) + "</strong><br>" +
            html((item.reply || item.message || item.objections || item.interests || "Interação registrada").slice(0, 130)) + "</li>").join("") + "</ul>" : "") +
          '<a class="text-link" href="' + href("conversas", client.id) + '">Ver histórico completo</a>';
        break;
      }
      case "conversation":
        await editConversation(client.id, false);
        prefillAgentForm({ message: command.value });
        break;
      case "schedule":
        if (dateLabel(command.value) === "—" || localDate(new Date(command.value + "T12:00:00")) !== command.value) {
          respond("Informe uma data válida no formato AAAA-MM-DD.");
          break;
        }
        const { revision } = await api<Profile>(profilePath(client.id));
        openModal(modal("Agendar próximo contato", scheduleContactFields(command.value), { description: clientLabel(client) }), async (form) => {
          await patch(clientPath(client.id) + "/reminder", revision, { nextContact: formValue(form, "nextContact") });
          return "Próximo contato atualizado.";
        });
        break;
      case "delete": await confirmDelete("contacts", client.id); break;
    }
  }

  async function routeChanged(): Promise<void> {
    if (dialog.open) dialog.close();
    quickCreate.open = false;
    const nextRoute = currentRoute();
    if (nextRoute.view !== route.view || nextRoute.id !== route.id) {
      chatFilters.date = "";
      clientDetailTab = undefined;
    }
    route = nextRoute;
    if (route.view !== "treinamento" && route.id) {
      activeClientId = route.id;
    }
    drawerOpen(false);
    const current = route;
    await refresh();
    if (current !== route) return;
    const picker = focusClientPicker ? main.querySelector<HTMLSelectElement>("[data-client]") : null;
    const chatHeading = route.view === "conversas"
      ? main.querySelector<HTMLElement>("#conversation-title, .conversation-workspace:not(.has-conversation) #conversation-directory-title")
      : null;
    focusClientPicker = false;
    if (!picker) window.scrollTo(0, 0);
    (picker ?? chatHeading ?? main).focus({ preventScroll: true });
    if (route.view === "treinamento" && route.id) safe(editExample(route.id));
  }

  async function updateEvaluation(form: HTMLFormElement, rate = false): Promise<void> {
    const client = data.contacts.find(({ id }) => id === form.dataset.contactId);
    const input = form.querySelector<HTMLTextAreaElement>("#evaluation-message");
    const feedback = main.querySelector<HTMLElement>("#evaluation-feedback");
    if (!client || !input || !feedback) return;
    const message = input.value;
    const evaluation: MessageEvaluation = { message };
    const hadResult = Boolean(evaluations.get(client.id)?.result);
    if (rate) {
      if (!/\p{L}/u.test(message)) {
        input.setCustomValidity("Escreva uma mensagem para avaliar.");
        input.reportValidity();
        return;
      }
      if (busyForms.has(form)) return;
      busyForms.add(form);
      const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submit) submit.disabled = true;
      try {
        evaluation.result = (await post<NonNullable<MessageEvaluation["result"]>>(
          clientPath(client.id) + "/message-evaluations", { message }, form)).data;
        if (!form.isConnected || input.value !== message) return;
      } finally {
        busyForms.delete(form);
        if (submit) submit.disabled = false;
      }
    }
    evaluations.set(client.id, evaluation);
    if (rate || hadResult) feedback.innerHTML = evaluationFeedback(evaluation.result);
    if (rate) feedback.querySelector<HTMLElement>("[data-evaluation-score]")?.focus();
  }

  function recordTabs(): HTMLButtonElement[] {
    return Array.from(dialog.querySelectorAll<HTMLButtonElement>('.dialog-tabs [role="tab"]'));
  }

  function selectRecordTab(tab: HTMLButtonElement): void {
    if (selectTab(tab, recordTabs())) dialog.querySelector(".dialog-body")?.scrollTo(0, 0);
  }

  function selectTab(tab: HTMLButtonElement, tabs: HTMLButtonElement[]): boolean {
    if (tab.getAttribute("aria-selected") === "true") return false;
    for (const button of tabs) {
      const active = button === tab;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(button.getAttribute("aria-controls") ?? "");
      if (panel) panel.hidden = !active;
    }
    return true;
  }

  function reportRecordField(field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
    const panel = field.closest<HTMLElement>('[role="tabpanel"][hidden]');
    const tab = panel && recordTabs().find((button) => button.getAttribute("aria-controls") === panel.id);
    if (tab) selectRecordTab(tab);
    field.reportValidity();
  }

  async function submitRecord(form: HTMLFormElement): Promise<void> {
    if (!commit || busyForms.has(form)) return;
    for (const input of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[required], textarea[required]")) {
      if (!input.value.trim()) {
        input.setCustomValidity("Preencha este campo.");
        reportRecordField(input);
        return;
      }
    }
    if (form.noValidate) {
      const invalid = form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        "input:invalid, select:invalid, textarea:invalid",
      );
      if (invalid) {
        reportRecordField(invalid);
        return;
      }
    }
    const values = new FormData(form);
    const messageField = form.querySelector<HTMLTextAreaElement>('[name="message"]');
    const replyDate = form.querySelector<HTMLInputElement>('[name="replyDate"]');
    if (messageField && !formValue(values, "message") && !formValue(values, "reply")) {
      messageField.setCustomValidity("Preencha a mensagem enviada, recebida ou o contexto.");
      messageField.reportValidity();
      return;
    }
    if (replyDate?.value && formValue(values, "reply") && replyDate.value < formValue(values, "date")) {
      replyDate.setCustomValidity("A data da resposta deve ser igual ou posterior à da interação.");
      replyDate.reportValidity();
      return;
    }
    const resultDate = form.querySelector<HTMLInputElement>('[name="outcomeDate"]');
    const interaction = formValue(values, "reply") && replyDate?.value || formValue(values, "date");
    if (resultDate && formValue(values, "outcome") !== outcomes[0] && (!resultDate.value || resultDate.value < interaction)) {
      resultDate.setCustomValidity("Informe uma data para o resultado, a partir da última interação registrada neste exemplo.");
      resultDate.reportValidity();
      return;
    }
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    busyForms.add(form);
    if (submit) submit.disabled = true;
    form.querySelector("[data-form-error]")?.remove();
    try {
      const message = await commit(values);
      if (message === undefined || !form.isConnected) return;
      const command = modalOrigin?.closest<HTMLButtonElement>("[data-action]")?.dataset;
      dialog.close();
      await refresh();
      if (command && !modalOrigin?.isConnected) {
        const equivalent = Array.from(main.querySelectorAll<HTMLButtonElement>("[data-action]"))
          .find((button) => button.dataset.action === command.action && button.dataset.id === command.id);
        (equivalent ?? main).focus({ preventScroll: true });
      }
      notify(message);
    } catch (error) {
      if (!form.isConnected) throw error;
      const fieldError = error instanceof CrmError ? Object.entries(error.fields)[0] : undefined;
      const name = fieldError?.[0].split(".").at(-1);
      const field = name ? form.elements.namedItem(name) : undefined;
      if (fieldError && (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement)) {
        field.setCustomValidity(fieldError[1]);
        reportRecordField(field);
      } else {
        const output = document.createElement("p");
        output.setAttribute("data-form-error", "");
        output.setAttribute("role", "alert");
        output.textContent = messageFor(error);
        form.querySelector(".dialog-body")?.prepend(output);
      }
    } finally {
      busyForms.delete(form);
      if (submit) submit.disabled = false;
    }
  }

  async function updateSearch(): Promise<void> {
    searches?.abort();
    const controller = new AbortController();
    searches = controller;
    const term = searchInput.value.trim();
    if (!term) {
      searchContent.innerHTML = searchResults();
      return;
    }
    searchContent.textContent = "Buscando…";
    try {
      const result = await read<Search>(query("search", { q: term }), controller.signal);
      if (!controller.signal.aborted && search.open) searchContent.innerHTML = searchResults(result);
    } catch (error) {
      if (!controller.signal.aborted) searchContent.textContent = messageFor(error);
    }
  }

  document.addEventListener("submit", (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    if (form.id === "record-form") {
      event.preventDefault();
      safe(submitRecord(form));
    } else if (form.id === "chat-composer") {
      event.preventDefault();
      safe(submitChatComposer(form, event.submitter));
    } else if (form.id === "assistant-form") {
      event.preventDefault();
      safe(updateEvaluation(form, true));
    } else if (form.id === "agent-form") {
      event.preventDefault();
      safe(runAgent(agentInput.value));
    }
  });

  dialog.addEventListener("beforeinput", (event) => {
    const input = event.target;
    if (event instanceof InputEvent && event.cancelable && input instanceof HTMLInputElement &&
        input.hasAttribute("data-client-phone") && deleteAcrossPhoneSeparator(input, event)) {
      event.preventDefault();
      input.setCustomValidity("");
    }
  });

  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
    if (dialog.contains(input)) {
      input.setCustomValidity("");
      if (input instanceof HTMLInputElement && input.hasAttribute("data-client-phone")) maskClientPhone(input);
      if (input.name === "date" || input.name === "replyDate" || input.name === "reply") {
        dialog.querySelector<HTMLInputElement>('[name="outcomeDate"]')?.setCustomValidity("");
        dialog.querySelector<HTMLInputElement>('[name="replyDate"]')?.setCustomValidity("");
        dialog.querySelector<HTMLTextAreaElement>('[name="message"]')?.setCustomValidity("");
      }
    } else if (input === searchInput) {
      safe(updateSearch());
    } else if (input.hasAttribute("data-chat-search")) {
      chatFilters.query = input.value;
      safe(refresh("directory"));
    } else if (input.hasAttribute("data-query")) {
      const filters = currentFilters();
      filters.query = input.value;
      filters.page = 1;
      safe(refresh("results"));
    } else if (input.form?.id === "chat-composer") {
      input.setCustomValidity("");
    } else if (input.form?.id === "assistant-form") {
      input.setCustomValidity("");
      safe(updateEvaluation(input.form));
    }
  });

  document.addEventListener("change", (event) => {
    const select = event.target;
    if (select instanceof HTMLInputElement && select.hasAttribute("data-chat-date")) {
      safe(filterChatDate(select));
      return;
    }
    if (!(select instanceof HTMLSelectElement)) return;
    if (dialog.contains(select)) select.setCustomValidity("");
    const key = select.dataset.filter;
    if (select.hasAttribute("data-results-period")) {
      resultsPeriod = select.value === "month" ? "month" : "day";
      safe(refresh("sales"));
    } else if (select.dataset.moveOpportunity) {
      safe(updateStage(select.dataset.moveOpportunity, select.value, true));
    } else if (select.hasAttribute("data-pending-filter")) {
      clientsFilter.pending = select.value === "pending";
      clientsFilter.page = 1;
      safe(refresh("results"));
    } else if (key === "segment" || key === "status") {
      const filters = currentFilters();
      filters[key] = select.value;
      filters.page = 1;
      safe(refresh("results"));
    } else if (select.hasAttribute("data-client")) {
      focusClientPicker = true;
      navigate(route.view, select.value);
    } else if (dialog.contains(select) && select.name === "outcome") {
      dialog.querySelector<HTMLInputElement>('[name="outcomeDate"]')?.setCustomValidity("");
    }
  });

  main.addEventListener("dragstart", (event) => {
    if (!(event.target instanceof Element) || !event.dataTransfer) return;
    const card = event.target.closest<HTMLElement>('[data-opportunity][draggable="true"]');
    if (!card?.dataset.opportunity || event.target.closest("a, button, select")) return;
    dragged = card.dataset.opportunity;
    event.dataTransfer.setData("text/plain", dragged);
    event.dataTransfer.effectAllowed = "move";
    card.classList.add("dragging");
  });

  function clearDrag(): void {
    main.querySelector(".dragging")?.classList.remove("dragging");
    main.querySelector(".drop-target")?.classList.remove("drop-target");
    dragged = "";
  }

  main.addEventListener("dragover", (event) => {
    if (!dragged || !(event.target instanceof Element)) return;
    const column = event.target.closest<HTMLElement>(".pipeline-column");
    if (!column) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    const previous = main.querySelector(".drop-target");
    if (previous === column) return;
    previous?.classList.remove("drop-target");
    column.classList.add("drop-target");
  });
  main.addEventListener("drop", (event) => {
    if (!dragged || !(event.target instanceof Element)) return;
    const stage = event.target.closest<HTMLElement>(".pipeline-column")?.dataset.stage;
    if (!stage) return;
    event.preventDefault();
    const id = dragged;
    clearDrag();
    safe(updateStage(id, stage, false));
  });
  main.addEventListener("dragend", clearDrag);

  main.addEventListener("focusout", (event) => {
    const form = event.target instanceof Element && event.target.closest<HTMLFormElement>("#chat-composer");
    if (form && event.relatedTarget instanceof Node && !form.contains(event.relatedTarget)) setChatSendOptions(form, false);
  });

  quickCreate.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && !quickCreate.contains(event.relatedTarget)) quickCreate.open = false;
  });

  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const target = event.target;
    const composer = main.querySelector<HTMLFormElement>("#chat-composer");
    if (composer && !composer.contains(target)) setChatSendOptions(composer, false);
    if (!quickCreate.contains(target)) quickCreate.open = false;
    if (target.closest("[data-menu]")) {
      drawerOpen(menu.getAttribute("aria-expanded") !== "true");
    } else if (target.closest("#agent-toggle")) {
      toggleAgent(agentPanel.hidden);
    } else if (target.closest("[data-agent-close], #agent-response a")) {
      toggleAgent(false);
    } else if (target === scrim) {
      drawerOpen(false);
      menu.focus();
    } else if (target.closest("[data-skip]")) {
      event.preventDefault();
      main.focus();
    } else if (target.closest("[data-open-search]")) {
      openSearch();
    } else if (target.closest("[data-close-search]") || target === search) {
      search.close();
    } else if (target.closest("[data-search-result]")) {
      const link = target.closest<HTMLAnchorElement>("[data-search-result]");
      search.close();
      if (link?.hash === window.location.hash) safe(routeChanged());
    } else if (target.closest("[data-close]") || target === dialog) {
      dialog.close();
    } else if (target.closest("[data-nav]")) {
      drawerOpen(false);
      if (target.closest<HTMLAnchorElement>("[data-nav]")?.hash === window.location.hash) main.focus();
    } else {
      const button = target.closest<HTMLButtonElement>("button[data-action], button[data-page]");
      if (!button) return;
      if (quickCreate.contains(button)) {
        quickCreate.open = false;
        createTrigger.focus();
      }
      const { action, id = "", page } = button.dataset;
      if (page) {
        currentFilters().page = Number(page);
        safe(refresh("results").then(() => main.querySelector<HTMLButtonElement>('[data-page]:not(:disabled)')?.focus()));
        return;
      }
      switch (action) {
        case "retry-read": safe(refresh(retryMode)); break;
        case "restore-legacy": safe(restoreLegacy()); break;
        case "contact": safe(editContact(id)); break;
        case "import-contacts": importContacts(); break;
        case "edit-conversation": safe(editConversation(id, true)); break;
        case "import-conversations": importConversations(id); break;
        case "mark-no-reply": markNoReply(id); break;
        case "delete-no-reply": deleteNoReply(id); break;
        case "clear-chat-date": {
          const input = main.querySelector<HTMLInputElement>("[data-chat-date]");
          if (!input) break;
          input.value = "";
          input.focus();
          safe(filterChatDate(input));
          break;
        }
        case "capture-opportunity": safe(captureOpportunity(id)); break;
        case "new-opportunity": safe(editOpportunity()); break;
        case "new-stage-opportunity": safe(editOpportunity("", stages[Number(id)])); break;
        case "edit-opportunity": safe(editOpportunity(id)); break;
        case "delete-contact": safe(confirmDelete("contacts", id)); break;
        case "delete-conversation": safe(confirmDelete("conversations", id)); break;
        case "delete-opportunity": safe(confirmDelete("opportunities", id)); break;
      }
    }
  });

  function handleTabInteraction(event: MouseEvent | KeyboardEvent): void {
    if (!(event.target instanceof Element)) return;
    const active = event.target.closest<HTMLButtonElement>('button[role="tab"]');
    const list = active?.closest('.dialog-tabs, [data-evaluation-tabs], .client-detail-tabs');
    if (!active || !list) return;
    const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
    const activate = (tab: HTMLButtonElement) => {
      if (dialog.contains(list)) selectRecordTab(tab);
      else if (selectTab(tab, tabs) && list.classList.contains("client-detail-tabs")) clientDetailTab = tab.id;
    };
    if (!(event instanceof KeyboardEvent)) {
      activate(active);
      return;
    }
    const index = tabs.indexOf(active);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = (index + 1) % tabs.length; break;
      case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    const tab = tabs[next];
    if (!tab) return;
    event.preventDefault();
    activate(tab);
    tab.focus();
  }

  document.addEventListener("click", handleTabInteraction);
  document.addEventListener("keydown", handleTabInteraction);

  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    commit = undefined;
    dialog.replaceChildren();
    modalOrigin?.focus({ preventScroll: true });
    modalOrigin = null;
  });

  search.addEventListener("keydown", (event) => {
    const links = Array.from(searchContent.querySelectorAll<HTMLAnchorElement>("[data-search-result]"));
    if (!links.length) return;
    if (event.key === "Enter" && document.activeElement === searchInput) {
      event.preventDefault();
      links[0]?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = links.findIndex((link) => link === document.activeElement);
      const next = event.key === "ArrowDown" ? (index + 1) % links.length : index <= 0 ? links.length - 1 : index - 1;
      links[next]?.focus();
    }
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const composer = target instanceof HTMLElement ? target.closest<HTMLFormElement>("#chat-composer") : null;
    if (composer && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      const choices = composer.querySelector<HTMLElement>("#chat-send-options");
      const trigger = composer.querySelector<HTMLButtonElement>("[data-chat-send]");
      const key = event.key.toLowerCase();
      if (key === "enter" && (target instanceof HTMLTextAreaElement || event.repeat)) {
        event.preventDefault();
        if (!event.repeat && trigger) composer.requestSubmit(trigger);
      } else if (choices && !choices.hidden && key === "escape") {
        event.preventDefault();
        setChatSendOptions(composer, false);
        trigger?.focus();
        return;
      } else if (choices && !choices.hidden && target instanceof Element && choices.contains(target) && (key === "a" || key === "b")) {
        event.preventDefault();
        const option = choices.querySelector<HTMLButtonElement>(`[value="${key === "a" ? "sent" : "received"}"]`);
        if (option && !event.repeat) composer.requestSubmit(option);
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openSearch();
    } else if (event.key === "Escape" && quickCreate.open) {
      quickCreate.open = false;
      createTrigger.focus();
    } else if (event.key === "Escape" && !search.open && !dialog.open && !agentPanel.hidden) {
      toggleAgent(false);
    } else if (event.key === "Escape" && !search.open && !dialog.open && drawer.classList.contains("sidebar-open")) {
      drawerOpen(false);
      menu.focus();
    }
  });

  window.addEventListener("hashchange", routeChanged);
  safe(refresh());
  if (route.view === "treinamento" && route.id) safe(editExample(route.id));
}
