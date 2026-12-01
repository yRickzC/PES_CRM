import { api, pages, query, recordPath, type Page, type Slice } from "./api";
import type { ChatEvent } from "./conversation-history";
import type { Contact, Conversation, Opportunity, Persona, TrainingExample } from "./model";
import type { Filters, View } from "./views";

export type Identity = Pick<Contact, "id" | "name" | "company">;
export type Profile = { contact: Contact; persona: Persona | null };
export type Estimate = {
  client: Identity; score: number; total: number; confidence: string; basis: string; status: string;
  hasRecentHistory: boolean; method: string; reviewedReply?: { text: string; date: string };
  factors: { label: string; points: number }[]; actions: string[]; positives: string[]; negatives: string[];
  lastMessageDate?: string;
};
export type MessageResult = {
  score: number;
  revisions: string[];
  candidateProbe?: { score: number | null } | null;
};
export type Insights = Record<"store" | "owner", { text: string; evidence: string }[]>;
export type Inbox = { client: Identity; lastEvent: { kind: ChatEvent["kind"]; date: string; time: string; preview: string } | null };
type WireEvent = { kind: ChatEvent["kind"]; date: string; time: string; text?: string; recordId?: string; channel?: Conversation["channel"]; revision?: string; details?: Partial<Pick<Conversation, "objections" | "interests" | "signal">> };
export type Events = Slice<ChatEvent> & { daysWithoutReply: number | null };
export type Deal = Opportunity & { client: Identity; revision: string; estimate: Estimate | null };
export type Facets = { segments: string[]; statuses: string[] };
export type Band = "Alto" | "Moderado" | "Baixo";
export const potentialBands = {
  Alto: { minimum: 70, range: "70–99%", color: "#3c63e9" },
  Moderado: { minimum: 45, range: "45–69%", color: "#7b8bc6" },
  Baixo: { minimum: 0, range: "0–44%", color: "#abb8d3" },
} satisfies Record<Band, { minimum: number; range: string; color: string }>;
export const bands = ["Alto", "Moderado", "Baixo"] as const;
export const potential = (score: number): Band =>
  bands.find((band) => score >= potentialBands[band].minimum) ?? "Baixo";
export type Priority = { client: Identity; score: number; action: string; lastMessageDate: string };
export type Metrics = {
  total: number; active: number; eligible: number; talking: number; won: number; lost: number;
  buckets: { key: string; won: number; lost: number }[];
  groups: { band: Band; count: number; percent: number }[];
};
export type Search = { clients: Identity[]; examples: Pick<TrainingExample, "id" | "title" | "outcome">[] };
export type RemoteView = {
  clientPage?: Page<Identity & Pick<Contact, "segment" | "status">>;
  facets?: Facets;
  inbox?: Inbox[];
  events?: Events;
  eventClient?: string;
  estimate?: Estimate;
  estimates?: Estimate[];
  insights?: Insights;
  deals?: Deal[];
  hasClients?: boolean;
  metrics?: Metrics;
  priorities?: Map<Band, Priority[]>;
};

export type WorkspaceData = { contacts: Contact[]; persona?: Persona; remote: RemoteView };

export const profilePath = (id: string) => recordPath("client-profiles", id);
export const clientPath = (id: string) => recordPath("clients", id);

function thinContact(client: Identity & Partial<Contact>): Contact {
  return { role: "", email: "", phone: "", location: "", notes: "", segment: "", products: "", audience: "",
    size: "", digitalPresence: "", status: "", nextContact: "", ...client };
}

export const read = <T>(path: string, signal?: AbortSignal) => api<T>(path, { signal }).then(({ data }) => data);
export const listClients = async (signal?: AbortSignal) => (await pages<Inbox>("inbox", signal)).items.map(({ client }) => thinContact(client));

export async function loadView(route: { view: View; id: string }, filters: Filters,
  chat: { query: string; date: string }, period: "day" | "month", active: string, signal: AbortSignal) {
  const remote: RemoteView = {};
  const data: WorkspaceData = { contacts: [], remote };
  const profile = async (id: string, insights = false) => {
    const [result, interpreted] = await Promise.all([
      read<Profile>(profilePath(id), signal),
      insights ? read<Insights>(clientPath(id) + "/persona-insights", signal) : undefined,
    ]);
    data.contacts = [result.contact, ...data.contacts.filter((client) => client.id !== id)];
    if (result.persona) data.persona = result.persona;
    remote.insights = interpreted;
  };
  const events = async (id: string, date?: string, kinds?: string) => {
    const result = await pages<WireEvent, Slice<WireEvent> & Pick<Events, "daysWithoutReply">>(
      query(clientPath(id) + "/events", { date, kinds }), signal);
    remote.events = { ...result, items: result.items.map(({ kind, date, time, text = "", recordId, channel, details, revision }): ChatEvent => {
      if (kind === "no-reply") return { kind, date, time: "", revision };
      const record: Conversation = {
        id: recordId ?? "", contactId: id, channel: channel ?? "Observação", date, time,
        message: kind === "received" ? "" : text, reply: kind === "received" ? text : "",
        objections: details?.objections ?? "", interests: details?.interests ?? "",
        signal: details?.signal ?? "Sem sinal explícito",
      };
      return { kind, date, time, text, record };
    }) };
    remote.eventClient = id;
  };
  const deals = async (params: Record<string, string>) => {
    const result = await pages<Deal>(query("opportunities", { include: "estimate", ...params }), signal);
    remote.deals = result.items;
  };
  switch (route.view) {
    case "dashboard": {
      const [metrics, priorities] = await Promise.all([
        read<Metrics>(query("dashboard", { period }), signal),
        Promise.all(bands.map(async (band) =>
          [band, (await pages<Priority>(query("dashboard/clients", { band }), signal)).items] as const)),
      ]);
      remote.metrics = metrics;
      remote.priorities = new Map(priorities);
      break;
    }
    case "contatos":
      if (route.id) {
        await Promise.all([profile(route.id, true), events(route.id, undefined, "sent,received"),
          deals({ contactId: route.id }), read<Estimate>(clientPath(route.id) + "/estimate", signal).then((value) => { remote.estimate = value; })]);
      } else {
        [remote.clientPage, remote.facets] = await Promise.all([
          read<NonNullable<RemoteView["clientPage"]>>(query("clients", { q: filters.query, pending: filters.pending,
            segment: filters.segment, status: filters.status, page: filters.page, pageSize: 8 }), signal),
          read<Facets>("clients/facets", signal),
        ]);
      }
      break;
    case "funil":
      await Promise.all([
        deals({ q: filters.query }),
        read<Page<Identity>>("clients?pageSize=1", signal).then(({ total }) => { remote.hasClients = total > 0; }),
      ]);
      break;
    case "conversas":
    case "assistente": {
      const chatView = route.view === "conversas";
      remote.inbox = (await pages<Inbox>(query("inbox", { q: chatView ? chat.query : "" }), signal)).items;
      data.contacts = remote.inbox.map(({ client }) => thinContact(client));
      const id = route.id || (!chatView ? data.contacts.find((client) => client.id === active)?.id || data.contacts[0]?.id : "");
      if (id) await Promise.all([profile(id), events(id, chatView ? chat.date : undefined)]);
      break;
    }
    case "treinamento":
      remote.estimates = (await pages<Estimate>("estimates", signal)).items;
      break;
  }
  return data;
}
