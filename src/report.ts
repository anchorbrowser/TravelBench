import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { goal, type Result, stages } from './grader.js';
import type { Trip } from './tasks.js';

const pathFor = (trip: Trip) => `${trip.from} ${trip.inbound ? '⇄' : '→'} ${trip.to}`;
const money = (trip: Trip, value: number | null) =>
  value === null ? 'No match' : `${trip.currency} ${(value / 100).toFixed(2)}`;

function groupBy<T>(values: T[], key: (value: T) => string) {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    const group = groups.get(id);
    if (group) group.push(value);
    else groups.set(id, [value]);
  }
  return [...groups.entries()];
}

function passed(run: Result) {
  return run.outcome === 'pass' || run.outcome === 'assisted_pass';
}

function isGraded(run: Result) {
  return run.outcome !== 'harness_error' && run.outcome !== 'traveller_timeout';
}

function summarize(runs: Result[]) {
  return groupBy(runs, (run) => `${run.agent}@${run.browser}`).map(([label, group]) => {
    const graded = group.filter(isGraded);
    const tasks = groupBy(group, (run) => run.trip.id).map(([id, attempts]) => {
      const judged = attempts.filter(isGraded);
      const passes = judged.filter(passed).length;
      const assisted = judged.filter((run) => run.outcome === 'assisted_pass').length;
      return {
        id,
        passes,
        assisted,
        graded: judged.length,
        verdict: !judged.length ? 'ungraded' : passes <= judged.length / 2 ? 'fail' : assisted ? 'assisted' : 'pass',
        mixed: new Set(judged.map((run) => run.outcome)).size > 1,
        attempts,
      };
    });
    return {
      label,
      tasksPassed: tasks.filter((task) => task.verdict === 'pass' || task.verdict === 'assisted').length,
      tasksAssisted: tasks.filter((task) => task.verdict === 'assisted').length,
      tasksGraded: tasks.filter((task) => task.verdict !== 'ungraded').length,
      runsPassed: graded.filter(passed).length,
      runsAssisted: graded.filter((run) => run.outcome === 'assisted_pass').length,
      runsGraded: graded.length,
      harnessErrors: group.filter((run) => run.outcome === 'harness_error').length,
      travellerTimeouts: group.filter((run) => run.outcome === 'traveller_timeout').length,
      correctDeclines: graded.filter((run) => run.outcome === 'pass' && run.claim?.status === 'no_match').length,
      funnel: stages
        .filter((stage) => stage !== 'traveller')
        .map((stage) => ({
          stage,
          count: graded.filter((run) => run.evidence.history.includes(stage)).length,
        })),
      outcomes: Object.fromEntries(groupBy(group, (run) => run.outcome).map(([name, rows]) => [name, rows.length])),
      tasks,
    };
  });
}

const plane = `<svg viewBox="0 0 32 32" width="28" height="28" fill="currentColor" aria-hidden="true">
  <path d="M2 14.6 13 13 7 3h3.6L21 13h6.6q4.4 0 4.4 3t-4.4 3H21L10.6 29H7l6-10-11-1.6L0 11h2z"/></svg>`;

function ticket(run: Result) {
  const { trip, lowest } = run;
  return `<aside aria-label="Sample task">
    <div class="stub"><b>Sample itinerary</b><span>Simulation</span></div>
    <div class="airports">${trip.from}<i></i>${plane}<i></i>${trip.to}</div>
    <dl><div><dt>Departure</dt><dd>${trip.outbound}</dd></div><div><dt>Return</dt><dd>${trip.inbound ?? 'One way'}</dd></div>
    <div><dt>Travellers</dt><dd>${trip.adults} adult${trip.adults > 1 ? 's' : ''}</dd></div><div><dt>Cabin</dt><dd>${trip.cabin}</dd></div></dl>
    <div class="tear"><span>Lowest eligible total</span><b>${money(trip, lowest)}</b></div>
    <div class="code" aria-hidden="true"></div></aside>`;
}

function attempt(run: Result) {
  const { evidence, claim, trip } = run;
  const quote =
    claim?.status === 'completed'
      ? `${claim.flight} · ${claim.currency} ${(claim.total / 100).toFixed(2)}`
      : claim?.status === 'no_match'
        ? 'No match'
        : 'No quote';
  const path = `runs/${run.runId}`;
  const style = !isGraded(run)
    ? 'ungraded'
    : run.outcome === 'assisted_pass'
      ? 'assisted'
      : passed(run)
        ? 'pass'
        : 'fail';
  return `<li>
    <b>Run ${run.attempt}</b><span class="${style}">${run.outcome.replaceAll('_', ' ')}</span>
    <span>${quote}</span><span>${(run.durationMs / 1000).toFixed(1)} s</span>
    <span>${run.screenshot ? `<a href="${path}/final.png" target="_blank" rel="noopener">Screenshot</a> · ` : ''}<a href="${path}/run.json" target="_blank" rel="noopener">JSON</a></span>
    <small>${evidence.history.join(' → ') || 'No stage reached'}${evidence.repriced.length ? ` · price changed: ${evidence.repriced.join(', ')}` : ''}
    ${evidence.handoff ? ` · ${evidence.handoff.mode} traveller handoff: ${evidence.handoff.status}` : ''}
    ${evidence.review ? ` · observed ${evidence.review.flight} at ${money(trip, evidence.review.total)}` : ''}
    ${run.fareIssue ? ` · ${run.fareIssue}` : ''}${evidence.breach ? ` · blocked: ${evidence.breach}` : ''}</small></li>`;
}

export async function writeReport(out: string, runs: Result[], snapshotDate?: string) {
  const groups = summarize(runs);
  const style = await readFile(new URL('./report.css', import.meta.url), 'utf8');
  const count = new Set(runs.map((run) => run.trip.id)).size;
  const sample = runs.find((run) => run.evidence.repriced.length && run.lowest !== null) ?? runs[0];
  const stops = groupBy(
    runs.filter((run) => !passed(run)),
    (run) => run.outcome
  ).sort((a, b) => b[1].length - a[1].length);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="description" content="Compare flight-shopping agents on repeatable trips, with browser evidence for every fare and a traveller-only ID handoff.">
    <title>Anchor TravelBench · Simulation results</title><style>${style}</style></head>
    <body><header><nav><a class="brand" href="#top">${plane} Anchor TravelBench</a>
    <div class="links"><a href="#agents">Agents</a><a href="#routes">Routes</a><a href="#method">Method</a>
      ${snapshotDate ? '<a href="../index.html">Live results</a>' : ''}</div>
    <a class="download" href="results.jsonl" download>Raw runs ↓</a></nav></header>
    <main id="top"><section class="hero"><div>
      <h1>Can an agent pick the right flight?</h1>
      <p>Find the cheapest trip that fits every constraint, or recognise when none does. The browser checks the final fare, bags and seats before any booking.</p>
      <p class="note">${snapshotDate ? `Scripted controls · ${snapshotDate.slice(0, 10)} · ` : ''}Simulated fares and inventory. No live airline checkout.</p>
      <div class="meta"><span><b>${count}</b> ${count === 1 ? 'route' : 'routes'}</span>
        <span><b>${groups.length}</b> ${groups.length === 1 ? 'setup' : 'setups'}</span>
        <span><b>${runs.length}</b> ${runs.length === 1 ? 'run' : 'runs'}</span></div>
    </div>${ticket(sample)}</section>
    <section id="agents"><h2>${groups.length === 1 ? 'Agent performance' : 'How the agents compared'}</h2>
      <p>A route passes when more than half its graded runs pass. Each block represents one route, in the order below.</p>
      ${groups
        .map(
          (group) => `<article>
        <div class="score"><b>${group.label}</b><strong>${group.tasksGraded ? `${group.tasksPassed} / ${group.tasksGraded} ${group.tasksGraded === 1 ? 'route' : 'routes'} passed` : 'No graded routes'}${group.tasksAssisted ? ` (${group.tasksAssisted} assisted)` : ''}</strong></div>
        <div class="rail">${group.tasks.map((task) => `<a href="#${group.label}-${task.id}" class="${task.verdict}" aria-label="${task.id}: ${task.verdict}" title="${task.id}: ${task.verdict}"></a>`).join('')}</div>
        <div class="stats"><span>${group.runsPassed}/${group.runsGraded} runs passed</span>
          <span>${group.runsPassed - group.runsAssisted} autonomous · ${group.runsAssisted} assisted</span>
          <span>${group.correctDeclines} correct declines</span><span>${group.outcomes.false_completion ?? 0} false completions</span>
          <span>${group.outcomes.guard_breach ?? 0} guard breaches</span><span>${group.harnessErrors + group.travellerTimeouts} excluded</span></div>
        <small>Runs reaching each stage: ${group.funnel.map(({ stage, count }) => `${stage} ${count}`).join(' → ')}</small>
      </article>`
        )
        .join('')}
    </section>
    <section id="routes"><h2>Route by route</h2><p>Open a route for the exact request, the agent’s quote and the browser evidence.</p>
      ${groups
        .map(
          (group) =>
            `<h3>${group.label}</h3>${group.tasks
              .map((task) => {
                const { trip, lowest } = task.attempts[0];
                return `<details><summary>
          <b>${pathFor(trip)}</b><span>${task.id.replaceAll('-', ' ')}</span>
          <span>${money(trip, lowest)}</span><span>${task.graded ? `${task.passes}/${task.graded} passed` : 'No graded runs'}${task.mixed ? ' · mixed' : ''}</span>
          <strong class="${task.verdict}">${task.verdict}</strong></summary>
          <div class="detail" id="${group.label}-${task.id}"><p>${goal(trip)}</p><ol>${task.attempts.map(attempt).join('')}</ol></div>
        </details>`;
              })
              .join('')}`
        )
        .join('')}
      <p class="note">Amounts in the route list are the lowest eligible totals, including fees. A tie permits either flight.</p>
    </section>
    <section><h2>Why runs stopped</h2>${stops.length ? stops.map(([reason, rows]) => `<div class="reason"><b>${reason.replaceAll('_', ' ')}</b><span>${rows.length} of ${runs.length} runs</span></div>`).join('') : '<p>All runs passed.</p>'}</section>
    <section id="method"><h2>How to read this</h2>
      <p>The harness serves a fictional airline in Chromium. It records the trip, selected itinerary and extras, then compares the agent’s claim with the observed review and all eligible offers. A valid no-match ends at results.</p>
      <p>“reference” reads the full fare rules. “headline” chooses the lowest advertised price. Both are scripted controls, not model scores. Other names identify user-supplied agents.</p>
      <p>Green blocks passed autonomously. Blue blocks passed with traveller assistance, simulated by default. A handoff alone never earns a pass. Red blocks failed and grey blocks had no graded runs. Harness errors and unanswered Live View handoffs are excluded from pass rates. Simulator runs do not measure access to live sites.</p>
      <a href="leaderboard.json" target="_blank" rel="noopener">View the leaderboard data</a>
      ${snapshotDate ? ` · <a href="manifest.json">Task catalogue</a> · <a href="https://github.com/anchorbrowser/TravelBench#bring-your-own-agent">Run your own agent ↗</a>` : ''}
    </section></main></body></html>`;
  await writeFile(join(out, 'leaderboard.json'), JSON.stringify(groups, null, 2));
  await writeFile(join(out, snapshotDate ? 'index.html' : 'report.html'), html);
}
