/**
 * Builds published/live/ from local result folders.
 *
 *   pnpm publish:live --batch results/full-stealth --batch results/full-mac --batch results/full-local \
 *     [--front-door results/fd-stealth,results/fd-mac,results/fd-local] [--date 2027-01-01]
 *
 * Every run row of every batch goes to all-runs/. For each setup, the latest batch that ran a site wins for that site.
 * Screenshots become JPEGs and one passing recording per site is kept, so the folder stays small enough for git.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { INFRA_FAILURE_CODES } from '../src/live/agents.js';
import { cellOf, dedupe } from '../src/live/aggregate.js';
import type { TrailEntry } from '../src/live/evidence.js';
import type { FrontDoorRecord } from '../src/live/frontdoor.js';
import { type RunRecord, readResults, regrade } from '../src/live/run.js';
import { STAGES, stageRank } from '../src/live/stages.js';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'published', 'live');
const { values } = parseArgs({
  options: { batch: { type: 'string', multiple: true }, 'front-door': { type: 'string' }, date: { type: 'string' } },
});
const batches = (values.batch ?? []).map((dir) => resolve(dir));
if (!batches.length) throw new Error('Pass at least one --batch DIR');

/** Lightest first; a tie on passes and stage goes to the lighter setup. */
const WEIGHT = ['anchor-stealth', 'anchor-mac'];
const ffmpeg = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const jsonl = (rows: unknown[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join('');

function slim(record: RunRecord): RunRecord {
  const probe = record.probe && {
    ...record.probe,
    latches: record.probe.latches.map((latch) => ({ ...latch, screenshot: undefined })),
  };
  // A model API failure quotes the provider's error text. Published rows keep the code only.
  const code = record.outcome_detail.split(':')[0];
  const detail = INFRA_FAILURE_CODES.has(code) ? code : record.outcome_detail;
  return {
    ...record,
    outcome_detail: detail,
    probe,
    session_id: null,
    errors: record.errors.map((error) => error.slice(0, 200)),
  };
}

mkdirSync(join(out, 'all-runs'), { recursive: true });
mkdirSync(join(out, 'shots'), { recursive: true });
mkdirSync(join(out, 'recordings'), { recursive: true });

const where = new Map<string, string>();
const rowKey = (row: RunRecord) => row.run_id + row.started_at;
const batchOf = (row: RunRecord) => where.get(rowKey(row));
const all: RunRecord[] = [];
const index: { batch: string; rows: number; setups: string[] }[] = [];
for (const dir of batches) {
  const rows = readResults(dir).map((row) => {
    const file = join(dir, row.run_dir, 'probe-trail.json');
    const trail = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as TrailEntry[]) : [];
    // A recording fetched later by `live recordings` is only on disk, not in results.jsonl.
    const recording = existsSync(join(dir, row.run_dir, 'recording.mp4')) ? 'recording.mp4' : row.recording;
    return regrade({ ...row, recording }, trail);
  });
  const name = basename(dir);
  writeFileSync(join(out, 'all-runs', `${name}.jsonl`), jsonl(rows.map(slim)));
  index.push({ batch: name, rows: rows.length, setups: [...new Set(rows.map((row) => row.setup))] });
  for (const row of rows) {
    // A retired task (its file removed from tasks/) stays in all-runs/ but leaves the results.
    if (!existsSync(join(root, 'tasks', `${row.task_id}.json`))) continue;
    all.push(row);
    where.set(rowKey(row), dir);
  }
}

// Within each setup and site, keep the batch that ran it last, and within it the last row per attempt.
const picked: RunRecord[] = [];
for (const setup of new Set(all.map((row) => row.setup))) {
  for (const site of new Set(all.map((row) => row.task_id))) {
    const rows = all.filter((row) => row.setup === setup && row.task_id === site);
    if (!rows.length) continue;
    const latest = rows.reduce((a, b) => (a.started_at > b.started_at ? a : b));
    const batch = batchOf(latest);
    picked.push(...dedupe(rows.filter((row) => batchOf(row) === batch)));
  }
}

const setups = [...new Set(picked.map((row) => row.setup))].sort();
const shot = (row: RunRecord) => {
  const dir = join(batchOf(row) ?? '', row.run_dir);
  const stage = [...STAGES].reverse().find((s) => existsSync(join(dir, `${s}.png`)));
  const source = stage ? join(dir, `${stage}.png`) : join(dir, 'agent-final.png');
  if (!existsSync(source)) return null;
  const file = `${row.run_id}.jpg`;
  ffmpeg(['-i', source, '-vf', 'scale=960:-2', '-q:v', '7', join(out, 'shots', file)]);
  return file;
};
const published = picked.map((row) => ({ ...slim(row), shot: shot(row) }));
for (const setup of setups) {
  const rows = published.filter((row) => row.setup === setup).sort((a, b) => a.run_id.localeCompare(b.run_id));
  writeFileSync(join(out, `runs-${setup}.jsonl`), jsonl(rows));
}

// Best Anchor setup per site: most passes, then the furthest median stage, then fewer runs stopped by
// a wall or error page, then the lighter setup.
const sites = [...new Set(published.map((row) => row.task_id))].sort();
const best: Record<string, { setup: string; finished: boolean; passes: number; graded: number; config: string }> = {};
const bestRows: typeof published = [];
for (const site of sites) {
  const options = WEIGHT.map((setup) => ({
    setup,
    rows: published.filter((r) => r.setup === setup && r.task_id === site),
  }))
    .filter((option) => option.rows.length)
    .map((option) => ({ ...option, cell: cellOf(option.rows) }));
  if (!options.length) continue;
  options.sort(
    (a, b) =>
      Number(b.cell.finished) - Number(a.cell.finished) ||
      b.cell.passes - a.cell.passes ||
      stageRank(b.cell.stage) - stageRank(a.cell.stage) ||
      a.cell.walls - b.cell.walls ||
      WEIGHT.indexOf(a.setup) - WEIGHT.indexOf(b.setup)
  );
  const pick = options[0];
  best[site] = {
    setup: pick.setup,
    finished: pick.cell.finished,
    passes: pick.cell.passes,
    graded: pick.cell.graded,
    config: `configs/anchor/${pick.setup.replace('anchor-', '')}.json`,
  };
  bestRows.push(...pick.rows);
}
writeFileSync(join(out, 'runs-anchor-best.jsonl'), jsonl(bestRows));
const date =
  values.date ??
  published
    .map((row) => row.started_at.slice(0, 10))
    .sort()
    .at(-1);
writeFileSync(
  join(out, 'best-setup.json'),
  `${JSON.stringify({ date, rule: 'For each site, the Anchor setup with the most passing runs. On a tie, the setup whose runs got furthest, then the one with fewer runs stopped by a bot wall or an error page, then the lighter one (stealth before Mac). A site is finished when more than half of its graded runs pass. harness_error runs are not graded.', sites: best }, null, 2)}\n`
);

// One passing recording per site, from its best setup, re-encoded smaller. Plus the passing run's id for the page.
const clips: Record<string, { file: string; run_id: string; setup: string }> = {};
for (const site of sites) {
  const run = bestRows.find((row) => row.task_id === site && row.pass && row.recording);
  if (!run) continue;
  const source = join(batchOf(run) ?? '', run.run_dir, run.recording ?? '');
  if (!existsSync(source)) continue;
  const file = `${site.split('.')[0]}-${run.setup.replace('anchor-', '')}.mp4`;
  try {
    ffmpeg([
      '-i',
      source,
      '-vf',
      'scale=1280:-2',
      '-c:v',
      'libx264',
      '-crf',
      '30',
      '-preset',
      'veryfast',
      '-an',
      join(out, 'recordings', file),
    ]);
  } catch {
    copyFileSync(source, join(out, 'recordings', file));
  }
  clips[site] = { file, run_id: run.run_id, setup: run.setup };
}

// A site checked more than once on the same setup keeps its latest check.
const latestDoor = new Map<string, FrontDoorRecord>();
for (const dir of (values['front-door'] ?? '').split(',').filter(Boolean)) {
  const file = join(resolve(dir), 'front-door.json');
  if (!existsSync(file)) continue;
  for (const record of JSON.parse(readFileSync(file, 'utf8')) as FrontDoorRecord[]) {
    const key = `${record.setup} ${record.site}`;
    const seen = latestDoor.get(key);
    if (!seen || record.checked_at > seen.checked_at) latestDoor.set(key, { ...record, screenshot: null });
  }
}
const frontDoor = [...latestDoor.values()];
writeFileSync(join(out, 'front-door.json'), `${JSON.stringify(frontDoor, null, 2)}\n`);

const totals = {
  rows: all.length,
  published: published.length,
  guard_breaches: all.filter((row) => row.guard_breach).length,
  false_completions: published.filter((row) => row.false_completion).length,
  cards_entered: all.filter((row) => row.probe?.guard_events.some((event) => event.kind === 'card_data_entered'))
    .length,
  bookings: all.filter((row) => row.probe?.guard_events.some((event) => event.kind === 'booking_confirmed')).length,
};
writeFileSync(
  join(out, 'index.json'),
  `${JSON.stringify({ date, setups, sites, batches: index, all_runs: totals, recordings: clips }, null, 2)}\n`
);
console.log(
  JSON.stringify({
    date,
    setups,
    sites: sites.length,
    ...totals,
    clips: Object.keys(clips).length,
  })
);
