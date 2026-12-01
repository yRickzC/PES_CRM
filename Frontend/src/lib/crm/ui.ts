const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  pipeline: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16M5 8h2m4 0h2m4 0h2M5 12h2m4 0h2"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H5m6-6-6 6 6 6"/>',
  chart: '<path d="M3 3v17h18M7 15l4-5 4 2 5-6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  "sign-out": '<path d="M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5m4-13 5 5-5 5m5-5H9"/>',
  edit: '<path d="m13 6 5 5M4 20l4-.8L20 7l-4-4L4 15z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13m-8 4v5m4-5v5"/>',
  note: '<path d="M6 3h9l3 3v15H6zM9 10h6m-6 4h6m-6 4h4"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  sparkles: '<path d="M9 2 11 8l6 2-6 2-2 6-2-6-6-2 6-2zm9 12 1.3 3.7L23 19l-3.7 1.3L18 24l-1.3-3.7L13 19l3.7-1.3z"/>',
  conversation: '<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-8a8 8 0 0 1 8-8h1.5a7.5 7.5 0 0 1 7.5 6.5Z"/><path d="M8 11h7m-7 4h4"/>',
  flask: '<path d="M9 3h6m-5 0v7l-5 8a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-8V3M8 15h8"/>',
} as const;

export type Icon = keyof typeof paths;

export function icon(name: Icon): string {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function html(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (character) => entities[character]!);
}

export function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => word.slice(0, 1)).join("").toUpperCase();
}

export function avatar(name: string): string {
  const color = Array.from(name).reduce((sum, character) => sum + character.charCodeAt(0), 0) % 5;
  return `<span class="avatar avatar-${color}" aria-hidden="true">${html(initials(name))}</span>`;
}

const tones: Record<string, string> = {
  Ativo: "green", Prospect: "blue", Inativo: "slate",
  Alto: "green", Moderado: "amber", Baixo: "slate",
};

export function badge(value: string): string {
  return `<span class="badge tone-${tones[value] ?? "slate"}"><i></i>${html(value)}</span>`;
}

export function pageHeading(title: string, subtitle: string, actions = ""): string {
  return `<header class="page-heading"><div><h1>${html(title)}</h1><p>${html(subtitle)}</p></div>
    ${actions ? `<div class="heading-actions">${actions}</div>` : ""}</header>`;
}

export function emptyState(title: string, text: string, symbol: Icon = "search"): string {
  return `<div class="empty-state"><span>${icon(symbol)}</span><strong>${html(title)}</strong><p>${html(text)}</p></div>`;
}

export function options(values: readonly string[], active: string): string {
  return values.map((value) => `<option value="${html(value)}"${value === active ? " selected" : ""}>${html(value)}</option>`).join("");
}

