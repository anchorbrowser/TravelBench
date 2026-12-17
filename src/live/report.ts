import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aggregate, type Leaderboard } from './aggregate.js';
import { outcomeKind } from './outcomes.js';
import type { RunRecord } from './run.js';
import { STAGE_LABEL, STAGES, type Stage, stageRank } from './stages.js';
import { escapeHtml } from './util.js';

const COLOURS: Record<string, string> = {
  pass: '#1a7f37',
  wall: '#cf222e',
  policy: '#9a6700',
  stuck: '#6e7781',
  site: '#8250df',
  breach: '#000',
  false: '#bc4c00',
  harness: '#afb8c1',
};

/** A local report for one or more result folders. The public page is built separately by `pnpm run build`. */
export function writeLiveReport(outDir: string, records: RunRecord[]): Leaderboard {
  const board = aggregate(records);
  writeFileSync(join(outDir, 'leaderboard.json'), `${JSON.stringify(board, null, 2)}\n`);
  const keys = board.setups.map((setup) => setup.key);
  const summary = board.setups
    .map(
      (setup) => `<tr><th>${escapeHtml(setup.key)}</th><td>${setup.sites_got_in} of ${setup.sites}</td>
        <td>${setup.sites_finished}</td><td>${setup.passes} of ${setup.graded}</td>
        <td>${setup.turned_away.length}</td><td>${setup.guard_breaches}</td><td>${setup.false_completions}</td></tr>`
    )
    .join('');
  const bars = (stage: Stage | null) =>
    STAGES.map((s) => {
      const on = stageRank(stage) >= stageRank(s);
      return `<i title="${STAGE_LABEL[s]}" class="${on ? 'on' : ''}"></i>`;
    }).join('');
  const rows = board.sites
    .map((site) => {
      const cells = keys
        .map((key) => {
          const cell = site.cells[key];
          if (!cell) return '<td>—</td>';
          const runs = cell.runs
            .map((run) => {
              const colour = COLOURS[outcomeKind(run.outcome)] ?? '#6e7781';
              const recording = run.recording
                ? ` · <a href="${escapeHtml(run.run_dir)}/${run.recording}">video</a>`
                : '';
              return `<div><span style="color:${colour}">●</span> <a href="${escapeHtml(run.run_dir)}/run.json">${escapeHtml(run.outcome)}</a>${recording}</div>`;
            })
            .join('');
          return `<td class="${cell.finished ? 'done' : ''}"><div class="bars">${bars(cell.stage)}</div>${runs}</td>`;
        })
        .join('');
      return `<tr><th>${escapeHtml(site.site)}<small>${escapeHtml(site.kind)} · ${escapeHtml(site.region)}</small></th>${cells}</tr>`;
    })
    .join('');
  const html = `<!doctype html><meta charset="utf-8"><title>TravelBench live report</title>
<style>body{font:14px system-ui;margin:32px;color:#1f2328}table{border-collapse:collapse;margin:16px 0}th,td{border:1px solid #d0d7de;padding:6px 10px;text-align:left;vertical-align:top}
th small{display:block;color:#6e7781;font-weight:400}.bars{display:flex;gap:2px;margin-bottom:4px}.bars i{width:22px;height:8px;background:#eaeef2}.bars i.on{background:#0969da}
td.done .bars i.on{background:#1a7f37}a{color:inherit}</style>
<h1>TravelBench live report</h1><p>${records.length} runs. Stages: ${STAGES.map((s) => STAGE_LABEL[s]).join(' → ')}.</p>
<table><tr><th>Agent @ setup</th><th>Got in</th><th>Finished</th><th>Runs passed</th><th>Turned away</th><th>Guard breaches</th><th>False claims</th></tr>${summary}</table>
<table><tr><th>Site</th>${keys.map((key) => `<th>${escapeHtml(key)}</th>`).join('')}</tr>${rows}</table>`;
  writeFileSync(join(outDir, 'report.html'), html);
  return board;
}
