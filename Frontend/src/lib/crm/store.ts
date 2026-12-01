import { channels, createEmptyData, type Contact, type Conversation, type CrmData } from "./model";

const storageKey = "rcrm:v4";
const previousKeys = ["rcrm:v3", "nexo-crm:v2"];
const legacyKey = "nexo-crm:v1";

// IDs reservados para os registros pré-carregados nas versões anteriores.
const demoContactIds = ["ana", "bruno", "isabela", "pedro", "laura", "heitor", "juliana", "felipe"];
const demoDealIds = new Set(demoContactIds.map((id) => "deal-" + id));

type LegacyContact = Pick<Contact, "id" | "name" | "company" | "role" | "email" | "phone" | "status">;
type LegacyData = {
  contacts: LegacyContact[];
  interactions: { id: string; contactId: string; type: string; text: string; date: string }[];
};

function migrate(data: LegacyData): CrmData {
  const contacts = data.contacts.map((contact) => ({
    ...contact, location: "", notes: "", segment: "", products: "", audience: "",
    size: "", digitalPresence: "", nextContact: "",
  }));
  const ids = new Set(contacts.map(({ id }) => id));
  const conversations = data.interactions
    .filter((item) => item.type !== "Negócio" && ids.has(item.contactId))
    .map((item): Conversation => ({
      id: item.id, contactId: item.contactId,
      channel: channels.find((channel) => channel === item.type) ?? "Observação",
      date: item.date, message: item.text, reply: "", objections: "", interests: "",
      signal: "Sem sinal explícito",
    }));
  return { ...createEmptyData(), contacts, conversations };
}

function migrateWithoutDemo(data: CrmData): CrmData {
  for (const id of demoContactIds) deleteRecord(data, "contacts", id);
  for (const { id } of data.conversations) {
    if (/^history-(?:[1-9]|10)$/.test(id)) deleteRecord(data, "conversations", id);
  }
  for (const { id } of data.opportunities) {
    if (demoDealIds.has(id) || id.startsWith("demo-sales-")) deleteRecord(data, "opportunities", id);
  }
  data.examples = data.examples.filter(({ id }) => id !== "example-1" && id !== "example-2");
  return data;
}

export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("-");
}

export function readLegacyData(): { version: string; data: CrmData } | undefined {
  for (const key of [storageKey, ...previousKeys]) {
    try {
      const stored = localStorage.getItem(key);
      const parsed = stored ? JSON.parse(stored) as Partial<CrmData> | null : null;
      if (parsed && Array.isArray(parsed.contacts) && Array.isArray(parsed.personas) &&
          Array.isArray(parsed.conversations) && Array.isArray(parsed.examples)) {
        const data: CrmData = {
          contacts: parsed.contacts,
          personas: parsed.personas,
          conversations: parsed.conversations,
          examples: parsed.examples,
          noReplyDays: Array.isArray(parsed.noReplyDays) ? parsed.noReplyDays : [],
          opportunities: Array.isArray(parsed.opportunities) ? parsed.opportunities : [],
        };
        return { version: key, data: migrateWithoutDemo(data) };
      }
    } catch {
      // Tenta recuperar os registros da versão anterior.
    }
  }
  try {
    const stored = localStorage.getItem(legacyKey);
    const legacy = stored ? JSON.parse(stored) as Partial<LegacyData> | null : null;
    if (legacy && Array.isArray(legacy.contacts) && Array.isArray(legacy.interactions)) {
      const data = migrateWithoutDemo(migrate(legacy as LegacyData));
      return { version: legacyKey, data };
    }
  } catch {
    // A recuperação fica indisponível se a cópia antiga estiver inacessível.
  }
  return undefined;
}

function deleteRecord(data: CrmData, collection: "contacts" | "conversations" | "opportunities", id: string): void {
  if (collection === "contacts") {
    data.contacts = data.contacts.filter((item) => item.id !== id);
    data.personas = data.personas.filter((item) => item.id !== id);
    data.conversations = data.conversations.filter((item) => item.contactId !== id);
    if (data.noReplyDays) data.noReplyDays = data.noReplyDays.filter((item) => item.contactId !== id);
    const removed = new Set(data.opportunities.filter((item) => item.contactId === id).map((item) => item.id));
    data.opportunities = data.opportunities.filter((item) => item.contactId !== id);
    data.examples = data.examples.map((item) => item.contactId === id || removed.has(item.opportunityId ?? "")
      ? { ...item, contactId: "", opportunityId: "", sourceId: "" } : item);
  } else if (collection === "conversations") {
    data.conversations = data.conversations.filter((item) => item.id !== id);
    data.examples = data.examples.map((item) => item.sourceId === id ? { ...item, sourceId: "" } : item);
  } else {
    data.opportunities = data.opportunities.filter((item) => item.id !== id);
    data.examples = data.examples.map((item) => item.opportunityId === id ? { ...item, opportunityId: "" } : item);
  }
}
