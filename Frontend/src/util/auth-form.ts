import { authApi, AuthApiError, authErrorMessage } from "./auth-api";
import { trimAuthField, validateAuth, type AuthErrors, type AuthFieldName, type AuthMode, type AuthValues } from "./auth-validation";

export function initializeAuthForm(form: HTMLFormElement): void {
  if (form.dataset.initialized === "true") return;
  form.dataset.initialized = "true";

  const mode: AuthMode = form.dataset.mode === "register" ? "register" : "login";
  const fields = Array.from(form.querySelectorAll<HTMLInputElement>("input[data-auth-input]"));
  const touched = new Set<AuthFieldName>();
  const status = form.querySelector<HTMLElement>("[data-auth-status]");
  const submit = form.querySelector<HTMLButtonElement>("button[type='submit']");
  const submitLabel = submit?.querySelector("span");
  const initialLabel = submitLabel?.textContent ?? "";
  let serverErrors: AuthErrors = {};
  let pending = false;

  function showStatus(message: string): void {
    if (!status) return;
    status.textContent = message;
  }

  function setPending(value: boolean): void {
    pending = value;
    form.setAttribute("aria-busy", String(value));
    if (submit) submit.disabled = value;
    if (submitLabel) submitLabel.textContent = value
      ? (mode === "register" ? "Enviando…" : "Entrando…")
      : initialLabel;
    for (const field of fields) field.readOnly = value;
  }

  function readValues(): AuthValues {
    const values: AuthValues = { name: "", email: "", password: "", confirmPassword: "" };
    for (const field of fields) values[field.name as AuthFieldName] = field.value;
    return values;
  }

  function showErrors(): void {
    const errors = validateAuth(readValues(), mode);
    for (const field of fields) {
      const name = field.name as AuthFieldName;
      const message = touched.has(name) ? errors[name] ?? serverErrors[name] : undefined;
      const error = form.querySelector<HTMLElement>(`[data-error-for="${name}"]`);
      field.setAttribute("aria-invalid", String(Boolean(message)));
      if (error) {
        error.textContent = message ?? "";
        error.hidden = !message;
      }
    }
  }

  for (const field of fields) {
    field.addEventListener("blur", () => {
      touched.add(field.name as AuthFieldName);
      showErrors();
    });

    field.addEventListener("input", () => {
      delete serverErrors[field.name as AuthFieldName];
      showStatus("");
      showErrors();
    });
  }

  for (const toggle of form.querySelectorAll<HTMLButtonElement>("[data-password-toggle]")) {
    const input = fields.find((field) => field.id === toggle.getAttribute("aria-controls"));
    if (!input) continue;
    toggle.hidden = false;
    toggle.addEventListener("click", () => {
      const visible = input.type === "password";
      input.type = visible ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(visible));
      toggle.setAttribute("aria-label", `${visible ? "Ocultar" : "Mostrar"} ${input.name === "confirmPassword" ? "confirmação de senha" : "senha"}`);
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending) return;
    serverErrors = {};
    for (const field of fields) touched.add(field.name as AuthFieldName);
    showErrors();

    const invalid = fields.find((field) => field.getAttribute("aria-invalid") === "true");
    if (invalid) {
      showStatus("Revise os campos indicados para continuar.");
      invalid.focus();
      return;
    }

    const { name, email, password } = readValues();
    const credentials = { email: trimAuthField(email), password };
    setPending(true);
    showStatus("");
    let redirecting = false;
    try {
      if (mode === "register") {
        await authApi.register({ ...credentials, name: trimAuthField(name) });
        if (submitLabel) submitLabel.textContent = "Entrando…";
      }
      await authApi.login(credentials);
      try {
        await authApi.session();
      } catch (error) {
        if (error instanceof AuthApiError && error.code === "session_expired") {
          throw new AuthApiError("session_unavailable", "Não foi possível manter a sessão. Verifique se o navegador permite cookies para o CRM.");
        }
        throw error;
      }
      window.location.assign("/crm");
      redirecting = true;
    } catch (error) {
      if (error instanceof AuthApiError) {
        serverErrors = error.fields;
        showErrors();
      }
      showStatus(authErrorMessage(error));
      fields.find((field) => field.getAttribute("aria-invalid") === "true")?.focus();
    } finally {
      if (!redirecting) setPending(false);
    }
  });

  form.noValidate = true;
  if (submit) submit.disabled = false;
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && pending) {
      form.reset();
      touched.clear();
      showErrors();
      setPending(false);
    }
  });
  if (mode === "login" && new URLSearchParams(window.location.search).get("sessao") === "expirada") {
    showStatus("Sua sessão expirou ou foi encerrada. Entre novamente.");
  }
}
