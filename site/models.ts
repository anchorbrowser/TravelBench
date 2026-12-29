/**
 * The "Models" section of the results page: the browser held still, the model changed. It is drawn from
 * published/models/board.json, the file `live board` writes, and it is left out when that file is missing.
 */
import type { Board, BoardRow } from '../src/live/board.js';

type Scored = BoardRow & { score: number };
type Priced = Scored & { cost_per_task_usd: number };
type Helpers = {
  esc: (value: unknown) => string;
  logo: (site: string, size?: number) => string;
  /** The display name of a site, such as "American Airlines" for aa.com. */
  name: (site: string) => string;
  repoUrl: string;
};
type Frame = {
  width: number;
  height: number;
  pad: { left: number; right: number; top: number; bottom: number };
  kind: string;
};

const X_TICKS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
const SETUP_NAMES: Record<string, string> = {
  'anchor-mac': 'the same Anchor session on Mac hardware',
  'anchor-stealth': 'the same Anchor session with a proxy and extra stealth',
};
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count: number) => WORDS[count] ?? String(count);
const round1 = (value: number) => (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, '');
const money = (value: number) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const tickMoney = (value: number) => `$${value < 0.01 ? value.toFixed(3) : value < 1 ? value.toFixed(2) : value}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function scatter(rows: Scored[], esc: Helpers['esc'], { width, height, pad, kind }: Frame): string {
  const priced = rows.filter((row): row is Priced => row.cost_per_task_usd !== null && row.cost_per_task_usd > 0);
  if (priced.length < 2) return '';
  const low = Math.min(...priced.map((row) => row.ci95?.[0] ?? row.score));
  const high = Math.max(...priced.map((row) => row.ci95?.[1] ?? row.score));
  const y0 = Math.max(0, Math.floor((low - 3) / 10) * 10);
  const y1 = Math.min(100, Math.ceil((high + 3) / 10) * 10);
  const x0 = Math.log10(Math.min(...priced.map((row) => row.cost_per_task_usd))) - 0.22;
  const x1 = Math.log10(Math.max(...priced.map((row) => row.cost_per_task_usd))) + 0.22;
  const x = (cost: number) => pad.left + ((Math.log10(cost) - x0) / (x1 - x0)) * (width - pad.left - pad.right);
  const y = (score: number) => height - pad.bottom - ((score - y0) / (y1 - y0)) * (height - pad.top - pad.bottom);

  const yTicks: number[] = [];
  for (let tick = y0; tick <= y1; tick += 10) yTicks.push(tick);
  const xTicks = X_TICKS.filter((tick) => Math.log10(tick) >= x0 && Math.log10(tick) <= x1);
  const grid = [
    ...yTicks.map(
      (tick) =>
        `<line class="grid" x1="${pad.left}" x2="${width - pad.right}" y1="${y(tick).toFixed(1)}" y2="${y(tick).toFixed(1)}"/><text class="tick" x="${pad.left - 9}" y="${(y(tick) + 4).toFixed(1)}" text-anchor="end">${tick}%</text>`
    ),
    ...xTicks.map(
      (tick) =>
        `<line class="grid" x1="${x(tick).toFixed(1)}" x2="${x(tick).toFixed(1)}" y1="${pad.top}" y2="${height - pad.bottom}"/><text class="tick" x="${x(tick).toFixed(1)}" y="${height - pad.bottom + 18}" text-anchor="middle">${tickMoney(tick)}</text>`
    ),
  ].join('');

  // Dots carry the number of their row in the table beside the plot. Names inside a plot this tight would sit
  // on top of each other.
  const marks = priced
    .map((row) => {
      const cx = x(row.cost_per_task_usd).toFixed(1);
      const cy = y(row.score).toFixed(1);
      const interval = row.ci95 ? `, 95% interval ${round1(row.ci95[0])} to ${round1(row.ci95[1])}` : '';
      const tip = `${row.label}: ${round1(row.score)}% of sites, ${money(row.cost_per_task_usd)} per site${interval}`;
      const whisker = row.ci95
        ? `<line class="whisker" x1="${cx}" x2="${cx}" y1="${y(row.ci95[0]).toFixed(1)}" y2="${y(row.ci95[1]).toFixed(1)}"/>`
        : '';
      return `<g class="point${row.complete ? '' : ' open'}" tabindex="0" data-tip="${esc(tip)}">${whisker}<circle cx="${cx}" cy="${cy}" r="10"/><text x="${cx}" y="${cy}" dy="4.2" text-anchor="middle">${rows.indexOf(row) + 1}</text></g>`;
    })
    .join('');

  const summary = priced
    .map((row) => `${row.label} ${round1(row.score)}% at ${money(row.cost_per_task_usd)} per site`)
    .join('; ');
  const middle = ((pad.top + height - pad.bottom) / 2).toFixed(1);
  return `<svg class="${kind}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`Sites passed against cost per site for each model. ${summary}.`)}">
      ${grid}
      <text class="axis" x="${((pad.left + width - pad.right) / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle">Cost per site in model tokens, log scale</text>
      <text class="axis" x="14" y="${middle}" text-anchor="middle" transform="rotate(-90 14 ${middle})">Sites passed</text>
      ${marks}
    </svg>`;
}

/** Two drawings of the same plot, so the text stays readable on a phone. CSS shows one of them. */
function plot(rows: Scored[], esc: Helpers['esc']): string {
  const wide = scatter(rows, esc, {
    width: 500,
    height: 468,
    pad: { left: 48, right: 14, top: 16, bottom: 52 },
    kind: 'wide',
  });
  if (!wide) return '';
  const narrow = scatter(rows, esc, {
    width: 360,
    height: 340,
    pad: { left: 46, right: 12, top: 14, bottom: 52 },
    kind: 'narrow',
  });
  return `<figure class="plot">
    ${wide}
    ${narrow}
    <figcaption>Each numbered dot is a model in the table. The line through it is the 95% interval of its score. Further left is cheaper, higher is better.</figcaption>
  </figure>`;
}

function modelRows(rows: Scored[], esc: Helpers['esc']): string {
  const body = rows
    .map((row, index) => {
      const interval = row.ci95 ? `<small>${round1(row.ci95[0])} to ${round1(row.ci95[1])}</small>` : '';
      const runs = row.per_run_scores.filter((score): score is number => score !== null);
      const tip =
        runs.length > 1
          ? `Run by run: ${runs.map((score) => `${round1(score)}%`).join(', ')}`
          : `${row.passed} of ${row.graded} graded runs passed`;
      const whisker = row.ci95
        ? `<i class="m-ci" style="left:${row.ci95[0]}%;width:${(row.ci95[1] - row.ci95[0]).toFixed(2)}%"></i>`
        : '';
      const gaps = row.complete
        ? ''
        : `<span class="m-gap">${plural(row.excluded_harness_errors + row.missing, 'run')} not graded yet</span>`;
      return `<div class="m-row" role="row">
      <div class="m-name" role="cell"><i class="m-n" aria-hidden="true">${index + 1}</i><span><strong>${esc(row.label)}</strong><small>${esc(row.vendor ?? '')}</small>${gaps}</span></div>
      <div class="m-score" role="cell"><b>${round1(row.score)}%</b>${interval}</div>
      <div class="m-bar" role="cell" tabindex="0" data-tip="${esc(tip)}"><i class="m-fill" style="width:${row.score}%"></i>${whisker}</div>
      <div class="m-num" role="cell"><b>${row.cost_per_task_usd === null ? 'n/a' : money(row.cost_per_task_usd)}</b><small>per site</small></div>
      <div class="m-num" role="cell"><b>${row.duration_s ? `${Math.round(row.duration_s.mean)} s` : 'n/a'}</b><small>per site</small></div>
    </div>`;
    })
    .join('\n');
  return `<div class="m-rows" role="table" aria-label="Score, cost and time for each model">
    <div class="m-row m-head" role="row"><span role="columnheader">Model</span><span role="columnheader">Sites passed</span><span role="columnheader">95% interval</span><span role="columnheader">Cost per site</span><span role="columnheader">Time per site</span></div>
${body}
  </div>`;
}

function siteGrid(board: Board, rows: Scored[], { esc, logo, name }: Helpers): string {
  const passes = (site: string) => rows.reduce((sum, row) => sum + (row.per_task[site]?.passed ?? 0), 0);
  const sites = [...board.tasks].sort((a, b) => passes(b) - passes(a) || name(a).localeCompare(name(b)));
  const head = sites
    .map(
      (site) =>
        `<span class="g-site" role="columnheader" data-tip="${esc(name(site))}">${logo(site, 20)}<span class="vh">${esc(name(site))}</span></span>`
    )
    .join('');
  const body = rows
    .map((row) => {
      const cells = sites
        .map((site) => {
          const cell = row.per_task[site];
          if (!cell || cell.graded === 0)
            return `<i class="g-cell none" role="cell" data-tip="${esc(`${name(site)}: not graded yet`)}"></i>`;
          const half = cell.passed * 2 >= cell.graded ? 'p2' : 'p1';
          const level = cell.passed === 0 ? 'p0' : cell.passed === cell.graded ? 'p3' : half;
          return `<i class="g-cell ${level}" role="cell" data-tip="${esc(`${name(site)}: ${cell.passed} of ${plural(cell.graded, 'run')} passed`)}"><span class="vh">${cell.passed} of ${cell.graded}</span></i>`;
        })
        .join('');
      return `<div class="g-row" role="row"><span class="g-name" role="rowheader">${esc(row.label)}</span>${cells}</div>`;
    })
    .join('\n');
  return `<div class="g-scroll"><div class="g-grid" role="table" aria-label="Runs passed by each model at each site" style="--sites:${sites.length}">
    <div class="g-row g-head" role="row"><span class="g-name" role="columnheader">Site</span>${head}</div>
${body}
  </div></div>
  <ul class="legend g-legend"><li><i class="g-cell p3"></i>Passed every run</li><li><i class="g-cell p2"></i>Passed half or more</li><li><i class="g-cell p1"></i>Passed fewer</li><li><i class="g-cell p0"></i>Passed none</li></ul>`;
}

/** Returns the section's HTML, or an empty string when there is no board to show. */
export function modelsSection(board: Board | null, helpers: Helpers): string {
  const rows = (board?.rows ?? []).filter((row): row is Scored => row.score !== null);
  if (!board || rows.length === 0) return '';
  const { esc, repoUrl } = helpers;
  const runs = board.runs;
  const started = rows
    .map((row) => row.first_run_at)
    .filter((at): at is string => Boolean(at))
    .sort()[0];
  const ended = rows
    .map((row) => row.last_run_at)
    .filter((at): at is string => Boolean(at))
    .sort()
    .at(-1);
  const sameDay = started && ended && day(started) === day(ended);
  const dates = started && ended ? (sameDay ? ` on ${day(started)}` : `, ${day(started)} to ${day(ended)}`) : '';
  const costs = rows.map((row) => row.cost_per_task_usd).filter((cost): cost is number => cost !== null && cost > 0);
  const spread = costs.length > 1 ? Math.round(Math.max(...costs) / Math.min(...costs)) : 0;
  const scores = rows.map((row) => row.score);
  const gap = round1(Math.max(...scores) - Math.min(...scores));
  const finding =
    spread > 1 ? ` The scores sit within ${gap} points of each other. The cost per site differs ${spread}-fold.` : '';
  const setups = [...new Set(rows.flatMap((row) => row.browser.split('+')))];
  const browser = (setups.length === 1 && SETUP_NAMES[setups[0]]) || 'the same Anchor browser session';
  const rate = board.rate_card ? ` at list prices read on ${day(`${board.rate_card.date}T00:00:00Z`)}` : '';
  const tries = runs * board.tasks.length;
  return `<section id="models" class="panel">
  <div class="panel-head"><h2>Same browser, ${inWords(rows.length)} models: who reaches the payment page, and at what cost?</h2><p>Here the browser stays the same and the model changes. Every model drove the same agent, with the same prompt, tools and limits, through ${browser}: ${plural(runs, 'run')} per site${dates}.${finding}</p></div>
  <div class="m-wrap">
  ${plot(rows, esc)}
  ${modelRows(rows, esc)}
  </div>
  <h3 class="g-title">Site by site, model by model</h3>
  ${siteGrid(board, rows, helpers)}
  <p class="m-note">Score is the share of sites passed, averaged over the runs. The interval is over sites, so ${tries} runs are not read as ${tries} independent tries. Cost is model tokens${rate}, with cached and uncached input priced apart; browser time is not in it. Time runs from the agent getting the task to its answer. Failed runs count in all three. <a href="${repoUrl}/tree/main/published/models">The table behind this section is in the repository.</a></p>
</section>`;
}
