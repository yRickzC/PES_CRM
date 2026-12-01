import type { Conversation } from "./model";
import type { WorkspaceData } from "./workspace-api";

export type ChatMessage = {
  kind: "sent" | "received" | "note";
  date: string;
  time: string;
  text: string;
  record: Conversation;
};

export type ChatEvent = ChatMessage | { kind: "no-reply"; date: string; time: ""; revision?: string };

export function conversationHistory(data: WorkspaceData, clientId: string): ChatEvent[] {
  return data.remote.eventClient === clientId ? data.remote.events?.items ?? [] : [];
}
