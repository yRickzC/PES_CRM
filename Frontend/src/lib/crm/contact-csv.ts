import { csvDate, parseCsv, type CsvTable } from "./csv";
import { formValue, readContactFields } from "./forms";
import { contactStatuses, personaFields, searchable, type Contact, type Persona } from "./model";

export const csvColumns = {
  company: ["Nome da empresa", "empresa", "loja", "organização", "razão social", "nome fantasia", "company", "company name", "organization"],
  name: ["Nome do contato", "nome completo", "nome", "cliente", "nome do cliente", "proprietário", "name", "full name", "contact name", "primeiro nome", "first name"],
  lastName: ["Sobrenome", "last name", "surname"],
  email: ["E-mail", "email address", "endereço de e-mail"],
  phone: ["Telefone", "celular", "whatsapp", "número de telefone", "phone", "phone number", "mobile phone number"],
  role: ["Cargo ou função", "cargo", "função", "job title", "title"],
  segment: ["Segmento", "setor", "indústria", "industry", "sector"],
  location: ["Localização da empresa", "localização", "endereço", "cidade", "location", "address", "city"],
  size: ["Porte", "porte da empresa", "company size"],
  digitalPresence: ["Presença digital", "site", "website", "website url"],
  products: ["Função (o que vende)", "o que vende", "produtos ou serviços", "produtos", "serviços", "products", "services"],
  audience: ["Público-alvo", "público", "target audience"],
  difficulties: ["Dificuldade", "principais dificuldades", "dificuldades", "challenges"],
  improvements: [personaFields.store.improvements, "oportunidades de melhoria"],
  positioning: [personaFields.store.positioning],
  objections: [personaFields.owner.objections, "objeção"],
  status: ["Relacionamento", "status", "relationship"],
  nextContact: ["Próximo contato", "next contact", "next contact date"],
  interests: ["Interesses", "interests"],
  goals: ["Objetivos", "goals"],
  needs: ["Necessidades", "needs"],
  notes: ["Nota", "observações", "notas", "notes", "comments"],
} as const satisfies Record<keyof Omit<Contact, "id"> | "lastName" |
  keyof typeof personaFields.store | keyof typeof personaFields.owner, readonly string[]>;

export type CsvColumn = keyof typeof csvColumns;
export type CsvMapping = Partial<Record<CsvColumn, number>>;
export type ContactCsv = CsvTable;
export type ContactImportRow = { line: number; contact: Omit<Contact, "id">; persona?: Omit<Persona, "id"> };

export function parseContactCsv(text: string): ContactCsv {
  return parseCsv(text, "O arquivo contém apenas o cabeçalho. Inclua uma linha para cada cliente.");
}

export function suggestCsvMapping(headers: string[]): CsvMapping {
  const normalize = (value: string) => searchable(value).replace(/[^a-z0-9]/g, "");
  const normalized = headers.map(normalize);
  const mapping: CsvMapping = {};
  for (const key of Object.keys(csvColumns) as CsvColumn[]) {
    for (const alias of csvColumns[key]) {
      const index = normalized.indexOf(normalize(alias));
      if (index === -1) continue;
      mapping[key] = index;
      break;
    }
  }
  const givenName = normalized[mapping.name ?? -1];
  if (givenName !== "firstname" && givenName !== "primeironome" && givenName !== "nome") delete mapping.lastName;
  return mapping;
}

export function previewContactCsv(csv: ContactCsv, mapping: CsvMapping, existing: readonly Contact[]) {
  const contacts: ContactImportRow[] = [];
  const issues: { line: number; reason: string }[] = [];
  const mappingError = mapping.company === undefined
    ? "Selecione a coluna do nome da empresa."
    : mapping.name === mapping.company ? "Escolha colunas diferentes para a empresa e o nome do contato." : "";
  let duplicates = 0;
  if (mappingError) return { contacts, issues, duplicates, mappingError };

  const identity = (name: string, company: string) => JSON.stringify([searchable(name), searchable(company)]);
  const emails = new Set(existing.map(({ email }) => email.trim().toLowerCase()).filter(Boolean));
  const identities = new Set(existing.map(({ name, company }) => identity(name, company)));
  const mapped = Object.keys(mapping) as CsvColumn[];

  for (const { line, cells } of csv.rows) {
    if (cells.length !== csv.headers.length) {
      issues.push({ line, reason: "Quantidade de colunas diferente do cabeçalho." });
      continue;
    }
    const values = new FormData();
    for (const key of mapped) values.set(key, cells[mapping[key] ?? -1] ?? "");
    const contact = readContactFields(values);
    const lastName = formValue(values, "lastName");
    if (formValue(values, "name") && lastName) contact.name += " " + lastName;
    const date = csvDate(contact.nextContact);
    const status = contact.status
      ? contactStatuses.find((value) => searchable(value) === searchable(contact.status)) : "Prospect";
    const email = contact.email.toLowerCase();
    const key = identity(contact.name, contact.company);

    let reason = "";
    if (!contact.company) reason = "Informe o nome da empresa.";
    else if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) reason = "E-mail inválido.";
    else if (date === undefined) reason = "Próximo contato inválido. Use DD/MM/AAAA ou AAAA-MM-DD.";
    else if (!status) reason = "Relacionamento inválido. Use Prospect, Ativo ou Inativo.";
    if (reason) {
      issues.push({ line, reason });
      continue;
    }
    if ((email && emails.has(email)) || identities.has(key)) {
      duplicates++;
      continue;
    }
    if (email) emails.add(email);
    identities.add(key);
    const improvements = formValue(values, "improvements");
    const positioning = formValue(values, "positioning");
    const objections = formValue(values, "objections");
    contacts.push({
      line,
      contact: { ...contact, nextContact: date ?? "", status: status ?? "Prospect" },
      ...(improvements || positioning || objections ? { persona: { store: { improvements, positioning }, owner: { objections } } } : {}),
    });
  }
  return { contacts, issues, duplicates, mappingError };
}
