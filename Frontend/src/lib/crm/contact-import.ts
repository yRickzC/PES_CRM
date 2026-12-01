import { decodeCsv } from "./csv";
import { csvColumns, parseContactCsv, previewContactCsv, suggestCsvMapping,
  type ContactCsv, type ContactImportRow, type CsvColumn, type CsvMapping } from "./contact-csv";
import { modal } from "./forms";
import { clientLabel, digitalPresences, type Contact } from "./model";
import { html } from "./ui";

const exampleRow = {
  company: "Loja Exemplo",
  email: "contato@empresa.example",
  phone: "(11) 90000-0000",
  status: "Prospect",
  notes: "Prefere contato pela manhã",
  segment: "Varejo",
  size: "Pequeno",
  products: "Vende móveis sob medida",
  digitalPresence: "Site e redes sociais",
  difficulties: "Poucos pedidos pelo site",
  improvements: "Simplificar o pedido de orçamento",
  positioning: "Móveis personalizados",
  objections: "Orçamento limitado",
  needs: "Centralizar os pedidos",
} satisfies Partial<Record<CsvColumn, string>>;
const exampleHeader = (Object.keys(exampleRow) as (keyof typeof exampleRow)[]).map((key) => csvColumns[key][0]).join(";");

export function contactImportDialog(): string {
  return modal("Importar clientes por CSV", `<div class="csv-import full">
    <label class="form-field"><span>Arquivo CSV</span>
      <input type="file" name="csv" accept=".csv,.tsv,text/csv,text/tab-separated-values" aria-describedby="csv-help">
    </label>
    <p class="muted-note" id="csv-help">Use o cabeçalho abaixo e uma linha por empresa. Preencha Nome da empresa e deixe em branco os campos opcionais que não tiver. O arquivo é lido neste navegador.</p>
    <figure class="csv-example" data-csv-example>
      <figcaption id="csv-example-title">Exemplo de estrutura do CSV</figcaption>
      <pre tabindex="0" aria-labelledby="csv-example-title"><code>${html(exampleHeader)}
${html(Object.values(exampleRow).join(";"))}</code></pre>
      <p class="muted-note">Opções de presença digital no cadastro · ${html(digitalPresences.join(", "))}.</p>
    </figure>
    <p class="csv-error" data-csv-error role="alert" hidden></p>
    <div data-csv-mapping hidden></div>
    <p class="muted-note" data-csv-status role="status"></p>
    <div data-csv-preview hidden></div>
  </div>`, { submitLabel: "Importar clientes", scrollable: true });
}

function mappingFields(csv: ContactCsv, mapping: CsvMapping): string {
  const fields = (keys: CsvColumn[]) => keys.map((key) =>
    `<label class="form-field"><span>${html(csvColumns[key][0])}</span><select data-csv-column="${key}">
      <option value="">${key === "company" ? "Selecione a coluna" : "Ignorar"}</option>
      ${csv.headers.map((header, index) => `<option value="${index}"${mapping[key] === index ? " selected" : ""}>${html(header || "Coluna " + (index + 1))}</option>`).join("")}
    </select></label>`).join("");
  const optional = (Object.keys(csvColumns) as CsvColumn[]).filter((key) => key !== "company");
  return `<section class="csv-mapping">
    <h3>Colunas da planilha</h3>
    <p class="muted-note">Confirme a coluna do nome da empresa. As colunas reconhecidas são selecionadas automaticamente.</p>
    <div class="csv-mapping-grid">${fields(["company"])}</div>
    <details class="csv-details"><summary>Revisar campos opcionais</summary>
      <div class="csv-mapping-grid">${fields(optional)}</div>
    </details>
  </section>`;
}

function previewMarkup({ contacts, issues, duplicates }: ReturnType<typeof previewContactCsv>): string {
  const visible = contacts.slice(0, 5);
  const invalid = issues.slice(0, 20);
  return `${visible.length ? `<section class="csv-preview">
    <h3>Prévia dos clientes</h3>
    ${contacts.length > visible.length ? `<p class="muted-note">Mostrando ${visible.length} de ${contacts.length} clientes.</p>` : ""}
    <div class="table-scroll" role="region" aria-label="Prévia dos clientes" tabindex="0">
      <table><thead><tr><th scope="col">Cliente</th><th scope="col">E-mail</th><th scope="col">Telefone</th></tr></thead>
        <tbody>${visible.map(({ contact: client }) =>
          `<tr><td>${html(clientLabel(client))}</td><td>${html(client.email || "—")}</td><td>${html(client.phone || "—")}</td></tr>`).join("")}</tbody>
      </table>
    </div>
  </section>` : ""}
  ${duplicates ? '<p class="muted-note">Entradas com o mesmo e-mail ou a mesma combinação de nome e empresa serão ignoradas.</p>' : ""}
  ${invalid.length ? `<details class="csv-details"${visible.length ? "" : " open"}>
    <summary>Ver linhas com erro</summary>
    <ul class="insight-list">${invalid.map(({ line, reason }) => `<li>Linha ${line} · ${html(reason)}</li>`).join("")}</ul>
    ${issues.length > invalid.length ? `<p class="muted-note">Mostrando ${invalid.length} de ${issues.length} erros.</p>` : ""}
  </details>` : ""}`;
}

export function mountContactImport(form: HTMLFormElement, existing: () => readonly Contact[]): () => ContactImportRow[] {
  const fileInput = form.querySelector<HTMLInputElement>('input[name="csv"]')!;
  const example = form.querySelector<HTMLElement>("[data-csv-example]")!;
  const columnFields = form.querySelector<HTMLElement>("[data-csv-mapping]")!;
  const status = form.querySelector<HTMLElement>("[data-csv-status]")!;
  const preview = form.querySelector<HTMLElement>("[data-csv-preview]")!;
  const error = form.querySelector<HTMLElement>("[data-csv-error]")!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  let csv: ContactCsv | undefined;
  let readVersion = 0;
  submit.disabled = true;

  function updatePreview(): ContactImportRow[] {
    if (!csv) return [];
    const mapping: CsvMapping = {};
    for (const select of columnFields.querySelectorAll<HTMLSelectElement>("select[data-csv-column]")) {
      if (select.value) mapping[select.dataset.csvColumn as CsvColumn] = Number(select.value);
    }
    const result = previewContactCsv(csv, mapping, existing());
    const { contacts, issues, duplicates, mappingError } = result;
    status.textContent = mappingError || `${contacts.length} para importar · ${duplicates} duplicadas · ${issues.length} com erro`;
    preview.hidden = Boolean(mappingError);
    preview.innerHTML = preview.hidden ? "" : previewMarkup(result);
    submit.disabled = contacts.length === 0;
    submit.textContent = contacts.length ? "Importar " + contacts.length + (contacts.length === 1 ? " cliente" : " clientes") : "Importar clientes";
    return contacts;
  }

  fileInput.addEventListener("change", async () => {
    const version = ++readVersion;
    const current = () => version === readVersion && form.isConnected && form.closest("dialog")?.open;
    const file = fileInput.files?.[0];
    csv = undefined;
    example.hidden = false;
    error.hidden = columnFields.hidden = preview.hidden = true;
    submit.disabled = true;
    submit.textContent = "Importar clientes";
    status.textContent = file ? "Lendo arquivo…" : "";
    if (!file) return;
    try {
      const contents = await file.arrayBuffer();
      if (!current()) return;
      csv = parseContactCsv(decodeCsv(contents));
      columnFields.innerHTML = mappingFields(csv, suggestCsvMapping(csv.headers));
      columnFields.hidden = false;
      updatePreview();
      example.hidden = true;
    } catch (cause) {
      if (!current()) return;
      csv = undefined;
      columnFields.hidden = preview.hidden = true;
      submit.disabled = true;
      status.textContent = "";
      error.hidden = false;
      error.textContent = cause instanceof Error ? cause.message : "Não foi possível ler o arquivo.";
    }
  });
  columnFields.addEventListener("change", updatePreview);
  return updatePreview;
}
