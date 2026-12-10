import { diagnosticsDashboard } from "@everyos/i18n/diagnostics-dashboard";
import { html } from "hono/html";
import { installationEstimates } from "./github-counter.ts";
import { DAY, RETENTION } from "./storage.ts";

const dashboardStyles = html`<style>
  :root {
    color-scheme: light dark;
    font:
      16px/1.5 system-ui,
      sans-serif;
  }
  body {
    margin: 0;
    background: light-dark(#f8fafc, #101827);
    color: light-dark(#18253a, #eff5ff);
  }
  main {
    max-width: 64rem;
    margin: auto;
    padding: clamp(1rem, 4vw, 3rem);
  }
  section {
    border: 1px solid light-dark(#d9e2ef, #344357);
    border-radius: 0.75rem;
    margin: 1.25rem 0;
    background: light-dark(white, #182336);
    padding: 1.25rem;
    overflow-wrap: anywhere;
  }
  h1,
  h2,
  p {
    margin: 0 0 0.5rem;
  }
  small,
  .muted {
    color: light-dark(#475569, #b9c8dd);
  }
  .chart {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    height: 8rem;
    gap: 1px;
    align-items: end;
    margin-block: 1rem;
    border-bottom: 1px solid;
  }
  .chart span {
    background: light-dark(#3159be, #89a9ff);
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    text-align: start;
    padding: 0.65rem 0.35rem;
    border-bottom: 1px solid light-dark(#d9e2ef, #344357);
  }
  summary {
    cursor: pointer;
    padding-block: 0.65rem;
  }
  article {
    padding-block: 0.75rem;
    border-bottom: 1px solid light-dark(#d9e2ef, #344357);
  }
  article p {
    white-space: pre-wrap;
  }
  .scroll {
    overflow-x: auto;
  }
  :focus-visible {
    outline: 2px solid light-dark(#1e40af, #89a9ff);
    outline-offset: 2px;
  }
</style>`;

export async function dashboard(env: Env, language: string, now: number) {
  const locale = /^en\b/i.test(language) ? "en" : "tr";
  const t = diagnosticsDashboard[locale];
  const cutoff = now - RETENTION;
  const [{ results: updates }, { results: errors }, { results: feedback }, estimates] =
    await Promise.all([
      env.DB.prepare(
        `SELECT json_extract(event.value, '$.to') AS version,
          COUNT(DISTINCT CASE WHEN json_extract(event.value, '$.outcome') = 'succeeded' THEN subject END) AS succeeded,
          COUNT(DISTINCT CASE WHEN json_extract(event.value, '$.outcome') = 'rolled-back' THEN subject END) AS rolled_back,
          COUNT(DISTINCT CASE WHEN json_extract(event.value, '$.outcome') = 'failed' THEN subject END) AS failed
         FROM submissions, json_each(payload, '$.events') AS event
         WHERE kind = 'report' AND received_at > ? AND json_extract(event.value, '$.kind') = 'update'
         GROUP BY version ORDER BY MAX(received_at) DESC LIMIT 15`,
      )
        .bind(cutoff)
        .all<{ version: string; succeeded: number; rolled_back: number; failed: number }>(),
      env.DB.prepare(
        `SELECT json_extract(payload, '$.version') AS version,
          json_extract(event.value, '$.component') AS component,
          json_extract(event.value, '$.operation') AS operation,
          json_extract(event.value, '$.code') AS code,
          json_extract(event.value, '$.frames') AS frames,
          MIN(received_at) AS first_seen,
          SUM(json_extract(event.value, '$.count')) AS occurrences
         FROM submissions, json_each(payload, '$.events') AS event
         WHERE kind = 'report' AND received_at > ? AND json_extract(event.value, '$.kind') = 'error'
         GROUP BY version, component, operation, code, frames
         ORDER BY MAX(received_at) DESC LIMIT 20`,
      )
        .bind(cutoff)
        .all<{
          version: string;
          component: string;
          operation: string;
          code: string;
          frames: string;
          first_seen: number;
          occurrences: number;
        }>(),
      env.DB.prepare(
        `SELECT received_at, json_extract(payload, '$.version') AS version,
          json_extract(payload, '$.category') AS category, json_extract(payload, '$.text') AS text
          FROM submissions WHERE kind = 'feedback' AND received_at > ?
          ORDER BY received_at DESC LIMIT 20`,
      )
        .bind(cutoff)
        .all<{
          received_at: number;
          version: string;
          category: "problem" | "suggestion";
          text: string;
        }>(),
      installationEstimates(env.DB, now),
    ]);
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  const empty = html`<p class="muted">${t.empty}</p>`;
  const maxEstimate = Math.max(1, ...estimates.map(({ estimate }) => estimate ?? 0));

  return html`<!doctype html>
    <html lang="${locale}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${t.title}</title>
        ${dashboardStyles}
      </head>
      <body>
        <main>
          <header>
            <h1>${t.title}</h1>
            <p class="muted">${env.DIAGNOSTICS_MODE === "full" ? t.intakeOn : t.intakeOff}</p>
          </header>
          <section>
            <h2>${t.estimates}</h2>
            <p class="muted">${t.estimateNote}</p>
            ${
              estimates.some(({ estimate }) => estimate !== null)
                ? html` <div class="chart" aria-hidden="true">
                      ${estimates.map(
                        ({ estimate }) =>
                          html`<span
                            style="height:${estimate === null ? 0 : Math.max(1, (100 * estimate) / maxEstimate)}%"
                          ></span>`,
                      )}
                    </div>
                    <details>
                      <summary>${t.showSamples}</summary>
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">${t.hour}</th>
                            <th scope="col">${t.estimate}</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${estimates.toReversed().map(
                            ({ hour, estimate }) =>
                              html`<tr>
                                <td>${date.format(hour)}</td>
                                <td>${estimate ?? "—"}</td>
                              </tr>`,
                          )}
                        </tbody>
                      </table>
                    </details>`
                : empty
            }
          </section>
          <section>
            <h2>${t.updates}</h2>
            ${
              updates.length
                ? html`<div class="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">${t.version}</th>
                          <th scope="col">${t.succeeded}</th>
                          <th scope="col">${t.rolledBack}</th>
                          <th scope="col">${t.failed}</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${updates.map(
                          (row) =>
                            html` <tr>
                              <th scope="row">${row.version}</th>
                              <td>${row.succeeded}</td>
                              <td>${row.rolled_back}</td>
                              <td>${row.failed}</td>
                            </tr>`,
                        )}
                      </tbody>
                    </table>
                  </div>`
                : empty
            }
          </section>
          <section>
            <h2>${t.errors}</h2>
            ${
              errors.length
                ? html`<div class="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">${t.version}</th>
                          <th scope="col">${t.error}</th>
                          <th scope="col">${t.count}</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${errors.map(
                          (row) =>
                            html` <tr>
                              <td>${row.version}</td>
                              <th scope="row">
                                <code>${row.code}</code><br />
                                <small>${row.component} · ${row.operation}</small>
                                ${row.frames !== "[]" ? html`<br /><small>${row.frames}</small>` : ""}
                                ${row.first_seen > now - DAY ? html`<br /><small>${t.newError}</small>` : ""}
                              </th>
                              <td>${row.occurrences}</td>
                            </tr>`,
                        )}
                      </tbody>
                    </table>
                  </div>`
                : empty
            }
          </section>
          <section>
            <h2>${t.feedback}</h2>
            ${
              feedback.length
                ? feedback.map(
                    (row) =>
                      html`<article>
                        <small
                          >${t[row.category]} · ${row.version} · ${date.format(row.received_at)}
                          UTC</small
                        >
                        <p>${row.text}</p>
                      </article>`,
                  )
                : empty
            }
          </section>
        </main>
      </body>
    </html>`;
}
