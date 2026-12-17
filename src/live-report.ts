import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LiveRun } from './live.js';

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export async function writeLiveReport(out: string, runs: LiveRun[]) {
  const style = await readFile(new URL('./report.css', import.meta.url), 'utf8');
  const graded = runs.filter((run) => run.outcome !== 'harness_error');
  const submitted = graded.filter((run) => run.evidence.some(({ stage }) => stage === 'submitted'));
  const details = graded.filter((run) => run.quote);
  const selected = graded.filter((run) => run.outcome === 'selection_verified');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Anchor TravelBench · Live searches</title><style>${style}
    .meta{flex-wrap:wrap;row-gap:12px}
    @media(max-width:640px){.meta span{width:50%;border:0;padding:0}summary strong{grid-column:1 / 3}}
    </style></head>
    <body><header><nav><a class="brand" href="#top">Anchor TravelBench</a>
    <a href="manifest.json">Tasks</a><a class="download" href="results.jsonl" download>Raw runs ↓</a></nav></header>
    <main id="top"><section><h1>Live flight searches</h1>
    <p>One adult, one way, economy. A scripted browser looked for a nonstop flight on each real site. No passenger details, holds or purchases. Prices are observations, not guaranteed offers.</p>
    <div class="meta"><span><b>${graded.length}</b> graded</span><span><b>${submitted.length}</b> submitted</span>
      <span><b>${details.length}</b> fares</span><span><b>${selected.length}</b> selections</span></div>
    <p class="note">${runs.length - graded.length} harness errors excluded. Every attempt and its stopping point are shown below.</p></section>
    <section><h2>Browser evidence</h2>
    <p>Open each row to see its screenshots. A fare on the results page does not prove the next screen accepted the selection.</p>
    ${runs
      .map((run) => {
        const { quote, task } = run;
        const root = `runs/${run.id}`;
        const price = quote ? `${quote.currency} ${(quote.amount / 100).toFixed(2)}` : 'No verified fare';
        return `<details><summary><b>${task.from} → ${task.to}</b><span>${task.site}</span><span>${task.date}</span>
        <span>${price}</span><strong class="${run.outcome === 'selection_verified' ? 'pass' : run.quote ? 'assisted' : 'ungraded'}">${run.outcome.replaceAll('_', ' ')}</strong></summary>
        <div class="detail"><p>${run.browser} · ${run.channel === 'chrome' ? 'Chrome' : 'Chromium'} ${escapeHtml(run.browserVersion ?? 'unavailable')} · Attempt ${run.attempt} · ${run.startedAt} · ${(run.durationMs / 1000).toFixed(1)} s</p>
        ${quote ? `<p>${escapeHtml(quote.airline)} ${escapeHtml(quote.flight)} · ${quote.depart}–${quote.arrive} (airport local) · Nonstop · ${price}</p>` : ''}
        <ol>${run.evidence.map((step) => `<li>${step.screenshot ? `<a href="${root}/${step.stage}.png" target="_blank" rel="noopener">${step.stage}</a>` : `<b>${step.stage}</b>`}<span>${escapeHtml(step.text)}</span></li>`).join('')}</ol>
        ${run.final ? `<a href="${root}/final.png" target="_blank" rel="noopener">Final screen</a> · ` : ''}
        <a href="${root}/run.json">Run JSON</a></div></details>`;
      })
      .join('')}
    </section><section><h2>What this measures</h2>
    <p>Direct airline drivers stop at a matching fare card. Google Flights can continue to its own selection screen. No driver follows a booking link. Selection counts are not comparable across these surfaces.</p>
    <p>Counts are attempts, not a model leaderboard. Challenges, login requests and unverified results are not “no flights”. Times and prices can change, and an advertised starting price is not an itinerary quote.</p>
    </section></main></body></html>`;
  await writeFile(join(out, 'report.html'), html);
}
