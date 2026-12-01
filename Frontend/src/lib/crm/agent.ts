import { searchable } from "./model";
import { navigation, type View } from "./views";

type AgentCommand =
  | { kind: "navigate"; view: View }
  | { kind: "find" | "history" | "delete"; query: string }
  | { kind: "filter"; field: "query" | "segment" | "status"; value: string }
  | { kind: "create"; name: string; company: string }
  | { kind: "conversation" | "schedule"; query: string; value: string }
  | { kind: "pending" }
  | { kind: "help" };

const routes: Record<string, View> = {
  dashboard: "dashboard", funil: "funil", "treinamento da ia": "treinamento",
  contatos: "contatos", avaliador: "assistente", "avaliador de mensagens": "assistente",
};

export function parseAgentCommand(input: string): AgentCommand {
  const original = input.trim();
  const command = searchable(original);
  const navigationRequest = command.match(/^(?:abrir|ir para|mostrar|exibir) (.+)$/);
  if (navigationRequest?.[1]) {
    const section = navigationRequest[1].replace(/^(?:o|a|os|as) /, "");
    const view = navigation.find(({ id, label }) => section === id || section === searchable(label))?.id
      ?? (Object.hasOwn(routes, section) ? routes[section] : undefined);
    if (view) return { kind: "navigate", view };
  }
  if (/^(?:(?:mostrar|listar|organizar|ver) )?(?:contatos|atividades|tarefas) pendentes?$/.test(command)) {
    return { kind: "pending" };
  }

  const filter = original.match(/^filtrar(?: clientes)? por (segmento|relacionamento|nome|empresa)\s+(.+)$/i);
  if (filter?.[1] && filter[2]) {
    const field = searchable(filter[1]);
    return { kind: "filter", field: field === "segmento" ? "segment"
      : field === "relacionamento" ? "status" : "query", value: filter[2].trim() };
  }
  const create = original.match(/^(?:cadastrar|criar|adicionar) cliente(?: (.+?)(?: (?:da empresa|na empresa|em) (.+))?)?$/i);
  if (create) return { kind: "create", name: create[1] ?? "", company: create[2] ?? "" };

  const history = original.match(/^(?:(?:consultar|ver|mostrar|abrir) )?(?:o )?(?:hist[oó]rico|conversas) d[aeo] (.+)$/i);
  if (history?.[1]) return { kind: "history", query: history[1] };
  const conversation = original.match(/^registrar conversa para ([^:]+?)(?:\s*:\s*(.+))?$/i);
  if (conversation?.[1]) return { kind: "conversation", query: conversation[1], value: conversation[2] ?? "" };
  const schedule = original.match(/^agendar (?:um )?retorno para (.+?) em (\d{4}-\d{2}-\d{2})$/i);
  if (schedule?.[1] && schedule[2]) return { kind: "schedule", query: schedule[1], value: schedule[2] };
  const remove = original.match(/^(?:excluir|remover|apagar) cliente (.+)$/i);
  if (remove?.[1]) return { kind: "delete", query: remove[1] };
  const find = original.match(/^(?:buscar|encontrar|localizar|procurar)(?: (?:o )?cliente)? (.+)$/i);
  if (find?.[1]) return { kind: "find", query: find[1] };
  return { kind: "help" };
}
