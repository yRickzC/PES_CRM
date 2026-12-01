const base = import.meta.env.PUBLIC_API_URL?.trim().replace(/\/+$/, "") ?? "";

export class CrmError extends Error {
  constructor(readonly status: number, message: string, readonly fields: Record<string, string> = {}) {
    super(message);
  }
}

type Options = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: object;
  revision?: string;
  key?: string;
  signal?: AbortSignal;
};

export async function api<T>(path: string, options: Options = {}) {
  if (base && import.meta.env.PROD && new URL(base).protocol !== "https:") {
    throw new CrmError(0, "Configure a URL da API com HTTPS.");
  }
  const headers = new Headers({ "X-Time-Zone": Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo" });
  if (options.body) headers.set("Content-Type", "application/json");
  if (options.revision) headers.set("If-Match", options.revision);
  if (options.key) headers.set("Idempotency-Key", options.key);
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(20_000);
    response = await fetch(base + "/api/" + path, {
      headers, method: options.method, body: options.body && JSON.stringify(options.body),
      credentials: "include", cache: "no-store", redirect: "error",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new CrmError(0, "Falha de conexão com o CRM. Tente novamente.");
  }
  if (response.status === 401) {
    window.location.replace("/?sessao=expirada");
    throw new CrmError(401, "Sua sessão expirou.");
  }
  const result = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new CrmError(response.status,
      response.status === 412 ? "O registro mudou. Reabra o formulário com os dados atualizados."
        : result?.message ?? "O serviço do CRM está indisponível.",
      result?.fields ?? {});
  }
  if (response.status !== 204 && result === undefined) throw new CrmError(0, "Resposta inesperada do CRM.");
  return { data: result as T, revision: response.headers.get("ETag") ?? "", removed: response.headers.has("X-No-Reply-Removed") };
}

export function query(path: string, fields: Record<string, string | number | boolean | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) if (value !== "" && value !== undefined) params.set(key, String(value));
  return path + (params.size ? "?" + params : "");
}

export const recordPath = (collection: string, id: string) => collection + "/" + encodeURIComponent(id);

export type Page<T> = { items: T[]; page: number; pageSize: number; total: number };
export type Slice<T> = { items: T[]; nextCursor: string | null };

export async function pages<T, R extends Slice<T> = Slice<T>>(path: string, signal?: AbortSignal) {
  const first = await api<R>(path, { signal }).then(({ data }) => data);
  const items = [...first.items];
  let cursor = first.nextCursor;
  while (cursor) {
    const next: Slice<T> = await api<Slice<T>>(path + (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(cursor), { signal })
      .then(({ data }) => data);
    items.push(...next.items);
    cursor = next.nextCursor;
  }
  return { ...first, items };
}
