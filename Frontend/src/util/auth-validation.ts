export type AuthMode = "login" | "register";
export type AuthFieldName = "name" | "email" | "password" | "confirmPassword";
export type AuthValues = Record<AuthFieldName, string>;
export type AuthErrors = Partial<Record<AuthFieldName, string>>;

export const AUTH_LIMITS = {
  nameMin: 2,
  nameMax: 100,
  email: 254,
  passwordMin: 8,
  passwordMax: 128,
} as const;

const encoder = new TextEncoder();

function allowsInternational(value: string): boolean {
  return value.codePointAt(0)! > 127 && !/[\p{White_Space}\p{Cc}\p{Cs}]/u.test(value);
}

export function isValidEmail(value: string): boolean {
  if (encoder.encode(value).length > AUTH_LIMITS.email) return false;

  const parts = value.split("@");
  if (parts.length !== 2) return false;

  const [local = "", domain = ""] = parts;
  const localBytes = encoder.encode(local).length;
  if (!local || localBytes > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return false;
  }

  if (!Array.from(local).every((character) => /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]/.test(character) || allowsInternational(character))) return false;
  if (!Array.from(domain).every((character) => /[a-zA-Z0-9.-]/.test(character) || allowsInternational(character))) return false;

  let hostname: string;
  try {
    hostname = new URL(`https://${domain}`).hostname;
  } catch {
    return false;
  }
  if (localBytes + 1 + hostname.length > AUTH_LIMITS.email) return false;

  const labels = hostname.split(".");
  const suffix = labels.at(-1) ?? "";
  return labels.length >= 2 && suffix.length >= 2 && /[a-z]/i.test(suffix) && labels.every((label) =>
    label.length >= 1 && label.length <= 63 && !label.startsWith("-") && !label.endsWith("-") && !/[^a-z0-9-]/i.test(label),
  );
}

export function trimAuthField(value: string): string {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
}

export function validateAuth(values: AuthValues, mode: AuthMode): AuthErrors {
  const errors: AuthErrors = {};

  if (mode === "register") {
    const name = trimAuthField(values.name);
    const length = Array.from(name).length;
    if (!name) errors.name = "Informe seu nome completo.";
    else if (length < AUTH_LIMITS.nameMin || length > AUTH_LIMITS.nameMax || /[\p{Cc}\p{Cs}]/u.test(name)) {
      errors.name = "Use de 2 a 100 caracteres válidos no nome.";
    }
  }

  const email = trimAuthField(values.email);
  if (!email) errors.email = "Informe seu e-mail.";
  else if (encoder.encode(email).length > AUTH_LIMITS.email) errors.email = "Use até 254 bytes no e-mail.";
  else if (!isValidEmail(email)) errors.email = "Informe um e-mail válido, como nome@exemplo.com.";

  const passwordLength = Array.from(values.password).length;
  if (!values.password) errors.password = "Informe sua senha.";
  else if (passwordLength < AUTH_LIMITS.passwordMin) errors.password = "Use pelo menos 8 caracteres na senha.";
  else if (passwordLength > AUTH_LIMITS.passwordMax) errors.password = "Use até 128 caracteres na senha.";
  else if (/\p{Cs}/u.test(values.password)) errors.password = "Informe uma senha com caracteres válidos.";

  if (mode === "register") {
    if (!values.confirmPassword) errors.confirmPassword = "Confirme sua senha.";
    else if (values.password !== values.confirmPassword) errors.confirmPassword = "As senhas precisam ser iguais.";
  }

  return errors;
}
