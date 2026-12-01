import { initializeCrm } from "../lib/crm/app";
import { initials } from "../lib/crm/ui";
import { authApi, AuthApiError, authErrorMessage } from "./auth-api";

export function mountCrmSession(): void {
  const panel = document.querySelector<HTMLElement>("[data-session-panel]")!;
  const status = document.querySelector<HTMLElement>("[data-session-status]")!;
  const retry = document.querySelector<HTMLButtonElement>("[data-session-retry]")!;
  const content = document.querySelector<HTMLElement>("[data-crm-content]")!;
  const signOut = document.querySelector<HTMLButtonElement>("[data-sign-out]")!;
  const signOutStatus = document.querySelector<HTMLElement>("[data-sign-out-status]")!;
  const name = document.querySelector<HTMLElement>("[data-profile-identity]")!;
  const email = document.querySelector<HTMLElement>("[data-profile-email]")!;
  const avatar = document.querySelector<HTMLElement>("[data-profile-avatar]")!;

  async function recover(): Promise<void> {
    status.textContent = "Verificando sua sessão…";
    retry.hidden = true;
    try {
      const profile = await authApi.session();
      name.textContent = profile.name;
      email.textContent = profile.email;
      avatar.textContent = initials(profile.name);
      content.hidden = false;
      initializeCrm();
      panel.hidden = true;
    } catch (error) {
      content.hidden = true;
      if (error instanceof AuthApiError && error.code === "session_expired") {
        window.location.replace("/?sessao=expirada");
        return;
      }
      status.textContent = authErrorMessage(error);
      retry.hidden = false;
    }
  }

  signOut.addEventListener("click", async () => {
    signOut.disabled = true;
    signOutStatus.textContent = "Encerrando sessão…";
    try {
      await authApi.logout();
      content.hidden = true;
      window.location.replace("/");
    } catch (error) {
      signOutStatus.textContent = authErrorMessage(error);
      signOut.disabled = false;
    }
  });
  retry.addEventListener("click", recover);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) window.location.reload();
  });
  void recover();
}
