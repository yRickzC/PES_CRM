import { clientSubtitle, dateLabel } from "./model";
import { avatar, badge, emptyState, html, icon } from "./ui";

import { potential, type Estimate, type WorkspaceData } from "./workspace-api";

function estimateRow(estimate: Estimate, expanded: boolean): string {
  const { client, score, status, hasRecentHistory, confidence, basis, reviewedReply, positives, negatives, actions, lastMessageDate } = estimate;
  const excerpt = reviewedReply?.text.trim() ?? "";
  const subtitle = clientSubtitle(client);
  return `<details class="client-estimate" name="client-estimates"${expanded ? " open" : ""}>
    <summary>
      <span class="identity">${avatar(client.name)}<span><strong>${html(client.name)}</strong>${subtitle ? `<small>${html(subtitle)}</small>` : ""}</span></span>
      <span class="estimate-status">${html(status)}</span>
      ${hasRecentHistory ? `<span class="rank-score"><strong>${score}%</strong>${badge(potential(score))}</span>` : ""}
      ${icon("down")}
    </summary>
    <div class="profile-body insights">
      ${hasRecentHistory ? `<div><h3>Confiança da estimativa · ${html(confidence)}</h3>
        <p class="muted-note">${html(basis)}</p></div>
        ${reviewedReply ? `<div class="estimate-evidence"><h3>Resposta considerada · ${html(dateLabel(reviewedReply.date))}</h3>
          <p class="muted-note">“${html(excerpt.length > 220 ? excerpt.slice(0, 220).trimEnd() + "…" : excerpt)}”</p>
        </div>` : ""}
        ${positives.length ? `<div><h3>Sinais positivos</h3><ul class="insight-list">${positives.map((text) => `<li>${html(text)}</li>`).join("")}</ul></div>` : ""}
        ${negatives.length ? `<div><h3>Alertas e objeções</h3><ul class="insight-list">${negatives.map((text) => `<li>${html(text)}</li>`).join("")}</ul></div>` : ""}
      ` : `<p class="muted-note">${lastMessageDate ? "Última mensagem registrada em " + html(dateLabel(lastMessageDate)) + ". " : ""}Registre uma interação recente para calcular a estimativa.</p>`}
      ${actions[0] ? `<div><h3>Próxima ação sugerida</h3><p class="muted-note">${html(actions[0])}</p></div>` : ""}
      <div class="feature-actions"><a class="button secondary" href="#conversas/${encodeURIComponent(client.id)}">Ver conversas${icon("arrow")}</a></div>
    </div>
  </details>`;
}

export function clientEstimates(data: WorkspaceData): string {
  const source = data.remote.estimates;
  if (!source) return `<div class="panel">${emptyState("Estimativas indisponíveis", "", "target")}</div>`;
  const estimates = [...source].sort((first, second) => Number(second.hasRecentHistory) - Number(first.hasRecentHistory));
  if (!estimates.length) return `<div class="panel">${emptyState("Nenhum cliente cadastrado", "Cadastre um cliente e registre conversas para acompanhar a estimativa.", "target")}</div>`;
  return `<section class="panel" aria-label="Estimativas dos clientes">
    ${estimates.map((estimate, index) => estimateRow(estimate, index === 0 && estimate.hasRecentHistory)).join("")}
  </section>`;
}
