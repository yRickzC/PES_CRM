import type { AuthErrors } from "./auth-validation";

export type AccountProfile = { id: string; name: string; email: string };
type Credentials = { email: string; password: string };
type ApiObject = Record<string, unknown>;

const api = import.meta.env.PUBLIC_API_URL?.trim().replace(/\/+$/, "") ?? "";
const unavailable = "O serviço de autenticação está indisponível. Tente novamente em instantes.";

export class AuthApiError extends Error {
  constructor(readonly code: string, message: string, readonly fields: AuthErrors = {}) {
    super(message);
    this.name = "AuthApiError";
  }
}

function record(value: unknown): ApiObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as ApiObject
    : undefined;
}

function unexpected(): AuthApiError {
  return new AuthApiError("unexpected_response", "O servidor retornou uma resposta inesperada. Tente novamente.");
}

export function authErrorMessage(error: unknown): string {
  return error instanceof AuthApiError ? error.message : unexpected().message;
}

async function request(endpoint: string, method: "GET" | "POST", payload?: object): Promise<ApiObject> {
  let response: Response;
  try {
    if (api && import.meta.env.PROD && new URL(api).protocol !== "https:") {
      throw new AuthApiError("invalid_api_url", "A URL de produção da API precisa usar HTTPS.");
    }
    response = await fetch(`${api}/api/auth/${endpoint}`, {
      method,
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      ...(payload ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
  } catch (error) {
    if (error instanceof AuthApiError) throw error;
    throw new AuthApiError("connection_error", "Não foi possível comunicar com o servidor. Verifique a conexão e tente novamente.");
  }

  if (response.status >= 500) throw new AuthApiError("unavailable", unavailable);

  let data: ApiObject | undefined;
  try {
    if (response.headers.get("content-type")?.includes("application/json")) {
      data = record(await response.json());
    }
  } catch {
    throw unexpected();
  }
  if (!data) throw unexpected();

  if (!response.ok) {
    if (typeof data.code !== "string" || typeof data.message !== "string") throw unexpected();
    const fields: AuthErrors = {};
    const returnedFields = record(data.fields);
    for (const field of ["name", "email", "password"] as const) {
      const message = returnedFields?.[field];
      if (typeof message === "string") fields[field] = message;
    }
    throw new AuthApiError(data.code, data.message, fields);
  }
  return data;
}

function message(data: ApiObject, code: string): string {
  if (data.code !== code || typeof data.message !== "string" || !data.message) throw unexpected();
  return data.message;
}

export const authApi = {
  async register(values: Credentials & { name: string }): Promise<void> {
    message(await request("register", "POST", values), "registration_received");
  },

  async login(values: Credentials): Promise<void> {
    message(await request("login", "POST", values), "signed_in");
  },

  async session(): Promise<AccountProfile> {
    const data = record((await request("session", "GET")).account);
    if (!data || typeof data.id !== "string" || typeof data.name !== "string" || typeof data.email !== "string") {
      throw unexpected();
    }
    return { id: data.id, name: data.name, email: data.email };
  },

  async logout(): Promise<void> {
    message(await request("logout", "POST"), "signed_out");
  },
};
