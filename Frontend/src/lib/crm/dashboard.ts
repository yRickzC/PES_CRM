import { dateLabel } from "./model";
import { badge, emptyState, html, icon, pageHeading, type Icon } from "./ui";
import { href, identity, link, panelHeading } from "./views";

import { potentialBands, type Band, type Metrics, type Priority, type WorkspaceData } from "./workspace-api";

export type ResultsPeriod = "day" | "month";

const chartDay = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });
const chartMonth = new Intl.DateTimeFormat("pt-BR", { month: "short" });

export function resultsChart(source: Metrics["buckets"] | undefined, period: ResultsPeriod): string {
  if (!source) return emptyState("Resultados indisponíveis", "", "chart");
  const daily = period === "day";
  const buckets = source.map((bucket) => {
    const date = new Date(bucket.key + (daily ? "" : "-01") + "T12:00:00");
    return { ...bucket, label: daily ? chartDay.format(date) : chartMonth.format(date).replace(".", "") };
  });
  const totals = buckets.reduce(
    (sum, { won, lost }) => ({ won: sum.won + won, lost: sum.lost + lost }),
    { won: 0, lost: 0 },
  );
  const caption = `<figcaption class="results-caption">
    <span class="results-range">${icon("calendar")}${daily ? "Últimos 7 dias" : "Últimos 6 meses"}<span class="sr-only"> · </span></span>
    <span class="results-legend">
      <span class="result-won"><strong>${totals.won}</strong> Vendas concluídas</span>
      <span class="result-lost"><strong>${totals.lost}</strong> Falhas</span>
    </span>
  </figcaption>`;

  if (!totals.won && !totals.lost) {
    return `<figure class="results-chart">${caption}
      <div class="results-empty">
        <span class="section-icon">${icon("chart")}</span>
        <div><strong>Nenhum fechamento neste período</strong>
          <p>As oportunidades aparecem aqui quando são concluídas ou perdidas no funil.</p></div>
        ${link("Ver funil", "funil")}
      </div>
    </figure>`;
  }

  const highest = Math.max(...buckets.flatMap(({ won, lost }) => [won, lost]));
  const intervalCount = 4;
  const step = Math.ceil(highest / intervalCount);
  const axisMax = step * intervalCount;
  const bar = (count: number, series: "won" | "lost") => `<div class="result-column result-${series}"
    style="--result-height:${count * 100 / axisMax}%">${count ? `<span>${count}</span>` : ""}</div>`;
  const grid = Array.from({ length: intervalCount + 1 }, (_, index) => {
    const level = intervalCount - index;
    return `<div class="result-tick" style="--tick-position:${level * 100 / intervalCount}%"><span>${level * step}</span></div>`;
  }).join("");

  return `<figure class="results-chart">${caption}
    <div class="results-plot" style="--bucket-count:${buckets.length};--axis-width:${String(axisMax).length}ch">
      <div class="results-grid" aria-hidden="true">${grid}</div>
      <ul class="result-buckets" role="list">
        ${buckets.map(({ key, label, won, lost }) => `<li>
          <span class="sr-only">${html(label)} · ${won} vendas concluídas · ${lost} falhas</span>
          <div class="result-bars" aria-hidden="true">${bar(won, "won")}${bar(lost, "lost")}</div>
          <time datetime="${key}" aria-hidden="true">${html(label)}</time>
        </li>`).join("")}
      </ul>
    </div>
  </figure>`;
}

function metric(label: string, value: number | string, summary: string, symbol: Icon, tone: string): string {
  return `<article class="metric-card">
    <div class="metric-top"><span class="metric-icon tone-${tone}">${icon(symbol)}</span>${html(label)}</div>
    <strong>${html(value)}</strong><div class="metric-footer">${html(summary)}</div>
  </article>`;
}

function distribution(groups: Metrics["groups"]): string {
  return `<div class="source-rows">${groups.map(({ band, count, percent: width }) => {
    const { color, range } = potentialBands[band];
    return `<div class="source-row" style="--source:${color};--width:${width}%">
      <div><span><i></i>${band} · ${range}</span><strong>${count}</strong><small>${width}%</small></div>
      <div class="source-track" aria-hidden="true"><i></i></div></div>`;
  }).join("")}</div>`;
}

function priorityClients(items: Priority[], band: Band): string {
  if (!items.length) return emptyState("Nenhum cliente nesta faixa", "A faixa é atualizada conforme os sinais registrados.", "target");
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="Clientes da categoria"><table><thead><tr>
    <th scope="col">Cliente</th><th scope="col">Potencial estimado</th><th scope="col">Próxima ação</th>
    <th scope="col">Última conversa</th><th scope="col"><span class="sr-only">Ação</span></th>
    </tr></thead><tbody>${items.map(({ client, score, action, lastMessageDate }) => `<tr>
      <td>${identity(client)}</td><td><div class="rank-score"><strong>${score}%</strong>${badge(band)}</div></td>
      <td class="priority-action">${html(action || "—")}</td>
      <td>${html(dateLabel(lastMessageDate))}</td>
      <td><a class="text-link" href="${href("contatos", client.id)}">Ver fatores</a></td>
    </tr>`).join("")}</tbody></table></div>`;
}

export function dashboard(data: WorkspaceData, period: ResultsPeriod = "day"): string {
  const heading = pageHeading("Visão geral", "Acompanhe os resultados comerciais e priorize clientes.");
  const { metrics, priorities } = data.remote;
  if (!metrics || !priorities) return heading + `<section class="panel">${emptyState("Indicadores indisponíveis", "", "chart")}</section>`;
  const firstBand = metrics.groups.find(({ band }) => priorities.get(band)?.length)?.band;
  return heading +
    `<div class="metrics-grid">
      ${metric("Total de clientes", metrics.total, metrics.active + " em acompanhamento", "users", "blue")}
      ${metric("Em conversa", metrics.talking, "Clientes em prospecção com mensagens registradas", "conversation", "amber")}
      ${metric("Vendas concluídas", metrics.won, "Oportunidades marcadas como concluídas", "check", "green")}
      ${metric("Falhas", metrics.lost, "Oportunidades marcadas como perdidas", "close", "red")}
    </div>
    <div class="analytics-grid">
      <section class="panel">${panelHeading("Resultados de vendas", "Oportunidades concluídas e perdidas pela data de encerramento.",
        `<label class="select-button results-period"><span class="sr-only">Período dos resultados</span><select data-results-period>
          <option value="day"${period === "day" ? " selected" : ""}>Por dia</option>
          <option value="month"${period === "month" ? " selected" : ""}>Por mês</option>
        </select>${icon("down")}</label>`)}
        <div data-sales-chart aria-live="polite">${resultsChart(metrics.buckets, period)}</div>
      </section>
      <section class="panel sources-panel">${panelHeading("Previsão de conversão", "Potencial dos clientes em acompanhamento, estimado por regras.")}
        ${distribution(metrics.groups)}<div class="source-footer"><span>Clientes elegíveis à prospecção</span><strong>${metrics.eligible}</strong></div>
      </section>
    </div>
    <section class="panel recent-panel">${panelHeading("Clientes com maior potencial", "Clientes por faixa de potencial estimado.", link("Ver funil", "funil"))}
      ${metrics.groups.map(({ band, count }) => `<details class="potential-group"${band === firstBand ? " open" : ""}>
        <summary>${badge(band)} <span>${potentialBands[band].range}</span><strong>${count} ${count === 1 ? "cliente" : "clientes"}</strong></summary>
        ${priorityClients(priorities.get(band) ?? [], band)}
      </details>`).join("")}</section>`;
}
