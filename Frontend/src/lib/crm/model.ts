export const contactStatuses = ["Ativo", "Prospect", "Inativo"] as const;
export const sizes = ["MEI", "Micro", "Pequeno", "Médio", "Grande"] as const;
export const digitalPresences = ["Sem presença digital", "Redes sociais", "Site próprio", "Site e redes sociais", "Outra"] as const;
export const channels = ["WhatsApp", "E-mail", "Ligação", "Reunião", "Observação", "Outro"] as const;
export const signals = ["Sem sinal explícito", "Interesse inicial", "Solicitou proposta", "Discutiu condições"] as const;
export const outcomes = ["Sem resultado", "Compra realizada", "Negociação perdida"] as const;
export const stages = ["Prospecção", "Contato", "Negociação", "Proposta", "Venda concluída", "Venda perdida"] as const;
export type Stage = (typeof stages)[number];
export type StageChange = { stage: Stage; date: string };
export type Opportunity = { id: string; contactId: string; title: string; stage: Stage; notes: string; changes: StageChange[] };

export function isClosed(stage: Stage): boolean {
  return stage === "Venda concluída" || stage === "Venda perdida";
}

export function moveOpportunity(item: Opportunity, stage: Stage, date = localDate()): Opportunity {
  return item.stage === stage ? item : { ...item, stage, changes: [...item.changes, { stage, date }] };
}

export type Contact = {
  id: string;
  name: string;
  role: string;
  email: string;
  phone: string;
  location: string;
  notes: string;
  company: string;
  segment: string;
  products: string;
  audience: string;
  size: string;
  digitalPresence: string;
  status: string;
  nextContact: string;
  interests?: string;
  goals?: string;
  needs?: string;
  difficulties?: string;
};

export function clientSubtitle({ name, company }: Pick<Contact, "name" | "company">): string {
  return name === company ? "" : company;
}

export function clientLabel(client: Pick<Contact, "name" | "company">): string {
  return [client.name, clientSubtitle(client)].filter(Boolean).join(" · ");
}

export const personaFields = {
  store: { improvements: "Oportunidade de melhoria", positioning: "Posicionamento" },
  owner: { objections: "Objeções" },
} as const;

export const legacyPersonaFields = {
  store: { audience: "Público", needs: "Necessidades comerciais" },
  owner: {
    goals: "Objetivos", interests: "Interesses", behavior: "Comportamento",
    challenges: "Dificuldades", communication: "Estilo de comunicação", priorities: "Prioridades",
    motivations: "Motivações de compra declaradas",
  },
} as const;

export type PersonaKind = keyof typeof personaFields;
export type PersonaProfile = Record<string, string>;
export type Persona = { id: string } & Record<PersonaKind, PersonaProfile>;

export type Conversation = {
  id: string;
  contactId: string;
  channel: string;
  date: string;
  time?: string;
  message: string;
  reply: string;
  replyDate?: string;
  replyTime?: string;
  objections: string;
  interests: string;
  signal: string;
};

export type TrainingExample = Omit<Conversation, "signal"> & {
  title: string;
  outcome: string;
  outcomeDate: string;
  notes: string;
  sourceId: string;
  opportunityId?: string;
  context?: {
    company: Record<string, string>;
    owner: Record<string, string>;
    personas: Record<PersonaKind, PersonaProfile>;
    history: Omit<Conversation, "contactId" | "id">[];
    negotiation: StageChange[];
  };
};

export type CrmData = {
  contacts: Contact[];
  personas: Persona[];
  conversations: Conversation[];
  noReplyDays?: { contactId: string; date: string }[];
  examples: TrainingExample[];
  opportunities: Opportunity[];
};

export function createEmptyData(): CrmData {
  return { contacts: [], personas: [], conversations: [], noReplyDays: [], examples: [], opportunities: [] };
}

export function localDate(date = new Date()): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function localDateTime(date = new Date()): string {
  const time = [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  return localDate(date) + "T" + time;
}

const fullDate = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric" });

export function dateLabel(date: string): string {
  const parsed = new Date(date + "T12:00:00");
  return Number.isNaN(parsed.getTime()) ? "—" : fullDate.format(parsed);
}

export function searchable(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

export function interactionDate(item: Conversation): string {
  return item.reply && item.replyDate ? item.replyDate : item.date;
}

export function interactionTime(item: Conversation): string {
  return (item.reply ? item.replyTime : item.time) ?? "";
}
