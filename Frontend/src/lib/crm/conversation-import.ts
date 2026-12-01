import { csvDate, decodeCsv, parseCsv } from "./csv";
import { modal } from "./forms";
import { channels, dateLabel, localDateTime, searchable, signals, type Contact, type Conversation } from "./model";
import { html } from "./ui";

type ImportedMessage = Omit<Conversation, "id"> & { line: number };

const template = "data;horário;tipo;mensagem;canal\r\n";
const example = template +
  "20/01/2026;09:30;Enviada;Olá! Você conseguiu ver a proposta?;WhatsApp\r\n" +
  "20/01/2026;10:15;Recebida;Sim. Podemos conversar amanhã?;";
const directions: Readonly<Record<string, "sent" | "received">> = {
  enviada: "sent", enviado: "sent", "mensagem enviada": "sent", sent: "sent",
  recebida: "received", recebido: "received", resposta: "received", "resposta recebida": "received", received: "received",
};

export function conversationImportDialog(client: Contact): string {
  return modal("Importar conversas por CSV", `<div class="csv-import full">
    <label class="form-field"><span>Arquivo CSV</span>
      <input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" aria-describedby="conversation-csv-help">
    </label>
    <div id="conversation-csv-help">
      <figure class="csv-example">
        <figcaption id="conversation-csv-example-title">Exemplo de CSV</figcaption>
        <pre tabindex="0" aria-labelledby="conversation-csv-example-title"><code>${html(example)}</code></pre>
        <p class="muted-note">Use uma linha por mensagem. Preencha Data (DD/MM/AAAA ou AAAA-MM-DD), Tipo (Enviada ou Recebida) e Mensagem.</p>
        <p class="muted-note">Horário (HH:MM) e Canal são opcionais. O canal padrão é WhatsApp.</p>
      </figure>
      <a class="plain-link" href="data:text/csv;charset=utf-8,${encodeURIComponent("\uFEFF" + template)}" download="modelo-conversas.csv">Baixar modelo CSV</a>
    </div>
    <p class="csv-error" data-csv-error role="alert" hidden></p>
    <p class="muted-note" data-csv-status role="status"></p>
    <div data-csv-preview hidden></div>
  </div>`, {
    description: client.name + " · Importação para o histórico do cliente",
    submitLabel: "Importar mensagens",
    scrollable: true,
  });
}

function previewConversationCsv(text: string, contactId: string) {
  const { headers, rows } = parseCsv(text, "Inclua pelo menos uma mensagem abaixo do cabeçalho.");
  const normalized = headers.map((header) => searchable(header));
  const column = (...names: string[]) => normalized.findIndex((header) => names.includes(header));
  const dateColumn = column("data", "date");
  const timeColumn = column("horario", "hora", "time");
  const typeColumn = column("tipo", "direcao", "direction", "type");
  const textColumn = column("mensagem", "texto", "message", "text");
  const channelColumn = column("canal", "channel");
  if ([dateColumn, typeColumn, textColumn].includes(-1)) {
    throw new Error("O CSV precisa das colunas Data, Tipo e Mensagem. Use o modelo para conferir o cabeçalho.");
  }

  const fingerprint = (date: string, time: string, kind: string, message: string, channel: string) =>
    JSON.stringify([date, time.replace(/^(\d{2}:\d{2}):00$/, "$1"), kind, message.trim().replace(/\r\n?/g, "\n"), channel]);
  const known = new Set<string>();
  const messages: ImportedMessage[] = [];
  const issues: { line: number; reason: string }[] = [];
  let duplicates = 0;
  const now = localDateTime();

  for (const { line, cells } of rows) {
    const date = csvDate(cells[dateColumn] ?? "");
    const time = (cells[timeColumn] ?? "").replace(/^(\d{2}:\d{2}):00$/, "$1");
    const direction = searchable(cells[typeColumn] ?? "");
    const kind = Object.hasOwn(directions, direction) ? directions[direction] : undefined;
    const message = cells[textColumn] ?? "";
    const channelName = searchable(cells[channelColumn] ?? "");
    const channel = channelName
      ? channels.find((value) => value !== "Observação" && (searchable(value) === channelName || (value === "E-mail" && channelName === "email")))
      : "WhatsApp";

    let reason = "";
    if (cells.length !== headers.length) reason = "Quantidade de colunas diferente do cabeçalho.";
    else if (!date) reason = "Data inválida.";
    else if (time && !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) reason = "Horário inválido. Use HH:MM.";
    else if (date + "T" + (time.slice(0, 5) || "00:00") > now) reason = "A data e o horário não podem estar no futuro.";
    else if (!kind) reason = "Use Enviada ou Recebida no campo Tipo.";
    else if (!message) reason = "Informe o texto da mensagem.";
    else if (!channel) reason = "Canal inválido. Use WhatsApp, E-mail, Ligação, Reunião ou Outro.";
    if (reason || !date || !kind || !channel) {
      issues.push({ line, reason });
      continue;
    }

    const key = fingerprint(date, time, kind, message, channel);
    if (known.has(key)) {
      duplicates++;
      continue;
    }
    known.add(key);
    messages.push({
      line,
      contactId, date, channel, objections: "", interests: "", signal: signals[0],
      ...(kind === "received" ? { message: "", reply: message, replyDate: date, replyTime: time }
        : { message, reply: "", time }),
    });
  }
  return { messages, issues, duplicates };
}

function previewMarkup({ messages, issues }: ReturnType<typeof previewConversationCsv>): string {
  const visible = messages.slice(0, 5);
  const errors = issues.slice(0, 20);
  return `${visible.length ? `<section class="csv-preview">
    <h3>Prévia das mensagens</h3>
    ${messages.length > visible.length ? `<p class="muted-note">Mostrando ${visible.length} de ${messages.length} mensagens.</p>` : ""}
    <div class="table-scroll" role="region" aria-label="Prévia das mensagens" tabindex="0">
      <table><thead><tr><th scope="col">Data</th><th scope="col">Tipo</th><th scope="col">Canal</th><th scope="col">Mensagem</th></tr></thead>
        <tbody>${visible.map(({ date, time, message, reply, replyTime, channel }) =>
          `<tr><td>${html(dateLabel(date))} ${html((replyTime ?? time ?? "").slice(0, 5))}</td>
            <td>${reply ? "Recebida" : "Enviada"}</td><td>${html(channel)}</td><td>${html(reply || message)}</td></tr>`).join("")}</tbody>
      </table>
    </div>
  </section>` : ""}
  ${errors.length ? `<details class="csv-details"${visible.length ? "" : " open"}>
    <summary>Ver linhas com erro</summary>
    <ul class="insight-list">${errors.map(({ line, reason }) => `<li>Linha ${line} · ${html(reason)}</li>`).join("")}</ul>
    ${issues.length > errors.length ? `<p class="muted-note">Mostrando ${errors.length} de ${issues.length} erros.</p>` : ""}
  </details>` : ""}`;
}

export function mountConversationImport(form: HTMLFormElement, contactId: string): () => ImportedMessage[] {
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]')!;
  const status = form.querySelector<HTMLElement>("[data-csv-status]")!;
  const preview = form.querySelector<HTMLElement>("[data-csv-preview]")!;
  const error = form.querySelector<HTMLElement>("[data-csv-error]")!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  let messages: ImportedMessage[] = [];
  let readVersion = 0;
  submit.disabled = true;

  fileInput.addEventListener("change", async () => {
    const version = ++readVersion;
    const current = () => version === readVersion && form.isConnected && form.closest("dialog")?.open;
    const file = fileInput.files?.[0];
    messages = [];
    error.hidden = preview.hidden = submit.disabled = true;
    submit.textContent = "Importar mensagens";
    status.textContent = file ? "Lendo arquivo…" : "";
    if (!file) return;
    try {
      const contents = await file.arrayBuffer();
      if (!current()) return;
      const result = previewConversationCsv(decodeCsv(contents), contactId);
      preview.innerHTML = previewMarkup(result);
      preview.hidden = !result.messages.length && !result.issues.length;
      messages = result.messages;
      status.textContent = `${messages.length} para importar · ${result.duplicates} duplicadas · ${result.issues.length} com erro`;
      if (messages.length) {
        submit.disabled = false;
        submit.textContent = messages.length === 1 ? "Importar 1 mensagem" : `Importar ${messages.length} mensagens`;
      }
    } catch (cause) {
      if (!current()) return;
      status.textContent = "";
      error.hidden = false;
      error.textContent = cause instanceof Error ? cause.message : "Não foi possível ler o arquivo.";
    }
  });
  return () => messages;
}
