import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import type { ModelUsage } from '../src/live/agents.js';
import {
  boardCsv,
  buildBoard,
  checkRates,
  costOf,
  quantile,
  type RateCard,
  runsCsv,
  taskInterval,
  tasksCsv,
  writeBoard,
} from '../src/live/board.js';
import type { RunRecord } from '../src/live/run.js';

const usage = (overrides: Partial<ModelUsage> = {}): ModelUsage => ({
  provider: 'test',
  model: 'model-a',
  reasoning_effort: 'max',
  calls: 10,
  input_tokens: 1_000,
  cached_input_tokens: 20_000,
  cache_write_tokens: 4_000,
  output_tokens: 2_000,
  reasoning_tokens: 1_500,
  ...overrides,
});

const record = (
  agent: string,
  task: string,
  attempt: number,
  pass: boolean,
  overrides: Partial<RunRecord> = {}
): RunRecord => ({
  schema_version: '1',
  run_id: `${agent}_${task}_${attempt}`,
  agent,
  model: agent,
  setup: 'anchor-mac',
  task_id: task,
  site: task,
  kind: 'airline',
  region: 'us',
  route: 'SEA-SFO',
  departure: '2027-02-02',
  attempt,
  stop_at: 'payment',
  started_at: `2026-12-2${attempt}T10:00:00.000Z`,
  duration_ms: 200_000,
  furthest_stage: pass ? 'payment' : 'flight',
  outcome: pass ? 'pass' : 'stuck_at_flight',
  outcome_detail: '',
  pass,
  guard_breach: false,
  false_completion: false,
  total_check: 'not_reported',
  claim: { status: pass ? 'completed' : 'failed', stage: null, total: null, flight: null, failure_code: null },
  page_total: null,
  currency: 'USD',
  steps: 40,
  cost_usd: null,
  usage: usage({ model: agent }),
  agent_duration_ms: 100_000,
  final_url: null,
  recording: null,
  session_id: null,
  run_dir: '',
  probe: null,
  errors: [],
  ...overrides,
});

const rates: RateCard = {
  date: '2026-12-28',
  currency: 'USD',
  unit: 'per 1M tokens',
  models: { 'model-a': { input: 8, cached_input: 0.2, cache_write: 10, output: 40 } },
};

test('quantiles interpolate and cost follows the rate card', () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([10], 0.9), 10);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([0, 10], 0.9), 9);
  assert.equal(costOf(usage(), rates.models['model-a']), (1_000 * 8 + 20_000 * 0.2 + 4_000 * 10 + 2_000 * 40) / 1e6);
});

test('the site interval is deterministic, and a single site has none', () => {
  const shares = [1, 1, 0, 2 / 3, 1 / 3, 1, 0, 1];
  const first = taskInterval(shares, 2_000, 7);
  assert.deepEqual(first, taskInterval(shares, 2_000, 7));
  assert.ok(first && first.ci95[0] < 0.625 && first.ci95[1] > 0.625);
  assert.ok(first && Math.abs(first.se - 0.1598) < 0.001);
  assert.equal(taskInterval([1], 100, 1), null);
});

test('a board scores each model over its runs and prices its tokens', () => {
  const tasks = ['a.com', 'b.com', 'c.com', 'd.com'];
  const passes: Record<string, boolean[][]> = {
    'model-a': [
      [true, true, true],
      [true, true, false],
      [true, false, false],
      [false, false, false],
    ],
    'model-b': [
      [true, false, false],
      [false, false, false],
      [false, false, false],
      [false, false, false],
    ],
  };
  const records = Object.entries(passes).flatMap(([agent, rows]) =>
    rows.flatMap((row, task) => row.map((pass, run) => record(agent, tasks[task], run + 1, pass)))
  );
  const board = buildBoard({
    records,
    rates,
    models: { 'model-a': { label: 'Model A', vendor: 'Lab A', effort: 'max' } },
    resamples: 500,
  });

  assert.deepEqual(
    board.rows.map((row) => row.agent),
    ['model-a', 'model-b']
  );
  const [first, second] = board.rows;
  assert.equal(first.rank, 1);
  assert.equal(second.rank, 2);
  assert.equal(first.tasks_graded, 4);
  assert.equal(first.label, 'Model A');
  assert.deepEqual(first.per_run_scores, [75, 50, 25]);
  assert.equal(first.score, 50);
  assert.equal(first.complete, true);
  assert.equal(first.graded, 12);
  assert.equal(first.browser, 'anchor-mac');
  assert.ok(first.ci95 && first.ci95[0] <= 50 && first.ci95[1] >= 50);
  assert.deepEqual(first.tokens_per_task, {
    input: 1_000,
    cached_input: 20_000,
    cache_write: 4_000,
    output: 2_000,
    reasoning: 1_500,
  });
  assert.equal(first.cost_per_task_usd, 0.132);
  assert.deepEqual(first.duration_s, { mean: 100, median: 100, p90: 100 });
  assert.equal(first.per_task['b.com'].passed, 2);
  assert.equal(second.score, 8.33);
  assert.equal(second.cost_per_task_usd, null);
  assert.equal(second.label, 'model-b');

  assert.equal(boardCsv(board).trim().split('\n').length, 3);
  assert.equal(runsCsv(board).trim().split('\n').length, 7);
  assert.match(tasksCsv(board), /b\.com,2\/3,0\/3/);
});

test('harness errors are left out, reruns replace them, and gaps are reported', () => {
  const tasks = ['a.com', 'b.com'];
  const failed = (code: string) => ({ status: 'failed', stage: null, total: null, flight: null, failure_code: code });
  const records = [
    record('model-a', 'a.com', 1, true),
    record('model-a', 'b.com', 1, false, { outcome: 'harness_error', usage: null }),
    record('model-a', 'b.com', 1, true),
    record('model-a', 'a.com', 2, false, { outcome: 'harness_error', usage: null }),
    record('model-a', 'b.com', 2, false, { claim: failed('refused') }),
    record('model-a', 'a.com', 3, false, { outcome: 'timeout' }),
    record('model-a', 'b.com', 3, false, { claim: failed('timeout') }),
    record('model-a', 'c.com', 1, true),
  ];
  const [row] = buildBoard({ records, tasks, runs: 3, resamples: 200 }).rows;
  assert.deepEqual(row.per_run_scores, [100, 0, 0]);
  // a.com passed one of its two graded runs and b.com one of its three, so the score is the mean of 1/2 and 1/3.
  assert.equal(row.score, 41.67);
  assert.equal(row.se, 8.33);
  assert.equal(row.graded, 5);
  assert.equal(row.excluded_harness_errors, 1);
  assert.equal(row.missing, 0);
  assert.equal(row.complete, false);
  assert.equal(row.refusals, 1);
  // One run the grader timed out, and one the agent reported as out of time.
  assert.equal(row.timeouts, 2);
  assert.equal(row.per_task['c.com'], undefined);
  assert.equal(row.attempts_with_usage, 5);
});

test('the score is the mean of each site\u2019s pass share, and the interval is the seeded one', () => {
  // Pass shares per site: 1, 1, 0, 2/3, 1/3, 1, 0, 1. The mean is 62.5.
  const passes = [3, 3, 0, 2, 1, 3, 0, 3];
  const records = passes.flatMap((count, task) =>
    [1, 2, 3].map((attempt) => record('model-a', `t${task}.com`, attempt, attempt <= count))
  );
  const [row] = buildBoard({ records }).rows;
  assert.equal(row.score, 62.5);
  assert.equal(row.se, 15.98);
  // 10,000 resamples from seed 20261228. Another seed or another count gives another upper end.
  assert.deepEqual(row.ci95, [33.33, 87.5]);

  // One site has a single graded run. Pooling the runs would give 33.33: each site counts once, so it is 50.
  const [uneven] = buildBoard({
    tasks: ['a.com', 'b.com'],
    runs: 2,
    records: [
      record('model-a', 'a.com', 1, true),
      record('model-a', 'b.com', 1, false),
      record('model-a', 'b.com', 2, false),
    ],
  }).rows;
  assert.equal(uneven.score, 50);
  assert.equal(uneven.passed, 1);
  assert.equal(uneven.graded, 3);
  assert.equal(uneven.missing, 1);
  assert.equal(uneven.complete, false);
  assert.equal(uneven.rank, 1);
});

test('a row with a site that has no graded run is listed last and gets no rank', () => {
  const tasks = ['a.com', 'b.com'];
  const full = (agent: string, pass: boolean) =>
    tasks.flatMap((task) => [1, 2].map((attempt) => record(agent, task, attempt, pass && task === 'a.com')));
  const board = buildBoard({
    tasks,
    runs: 2,
    records: [
      // Model C passed every run it has, and all of them are at one site.
      record('model-c', 'a.com', 1, true),
      record('model-c', 'a.com', 2, true),
      record('model-c', 'b.com', 1, false, { outcome: 'harness_error', usage: null }),
      ...full('model-a', true),
      ...full('model-b', false),
    ],
  });
  assert.deepEqual(
    board.rows.map((row) => [row.agent, row.rank, row.score, row.tasks_graded]),
    [
      ['model-a', 1, 50, 2],
      ['model-b', 2, 0, 2],
      ['model-c', null, 100, 1],
    ]
  );
  assert.match(board.scoring, /a row with such a task is listed after the others and gets no rank/);
  const lines = boardCsv(board).trim().split('\n');
  assert.equal(
    lines[0].split(',').slice(0, 13).join(','),
    'rank,model,vendor,provider,api_model,reasoning_effort,score,standard_error,ci95_low,ci95_high,per_run_scores,tasks,graded_tasks'
  );
  assert.match(lines[3], /^,model-c,/);
});

test('a label with runs on two browser setups stops the board until one setup is picked', () => {
  const records = ['anchor-mac', 'anchor-stealth'].flatMap((setup) => [
    record('model-a', 'a.com', 1, setup === 'anchor-mac', { setup }),
    record('model-a', 'b.com', 1, true, { setup }),
  ]);
  assert.throws(() => buildBoard({ records }), /model-a has runs on 2 browser setups \(anchor-mac, anchor-stealth\)/);
  const [mac] = buildBoard({ records, setup: 'anchor-mac' }).rows;
  assert.equal(mac.browser, 'anchor-mac');
  assert.equal(mac.graded, 2);
  assert.equal(mac.missing, 0);
  assert.equal(mac.score, 100);
  assert.equal(buildBoard({ records, setup: 'anchor-stealth' }).rows[0].score, 50);
});

test('the run that started last stands, whatever order the results come in', () => {
  const early = record('model-a', 'a.com', 1, false, { started_at: '2026-12-21T10:00:00.000Z' });
  const late = record('model-a', 'a.com', 1, true, { started_at: '2026-12-21T12:00:00.000Z' });
  assert.equal(buildBoard({ records: [early, late] }).rows[0].score, 100);
  assert.equal(buildBoard({ records: [late, early] }).rows[0].score, 100);
});

test('a row is one model: two models under one label, or another model than the models file names, stop the board', () => {
  const other = record('model-a', 'b.com', 1, true, { usage: usage({ model: 'model-z' }) });
  assert.throws(
    () => buildBoard({ records: [record('model-a', 'a.com', 1, true), other] }),
    /model-a holds runs of 2 models \(model-a, model-z\)/
  );
  assert.throws(
    () => buildBoard({ records: [record('model-a', 'a.com', 1, true)], models: { 'model-a': { model: 'model-z' } } }),
    /model-a is model-z in the models file, but its runs used model-a/
  );
});

test('a rate card with a missing price is refused', () => {
  const broken = {
    ...rates,
    models: { 'model-a': { input: 8, cached_input: 0.2, output: 40 } },
  } as unknown as RateCard;
  assert.throws(() => checkRates(broken), /The rate for model-a needs a price of zero or more for cache_write/);
  assert.throws(() => buildBoard({ records: [record('model-a', 'a.com', 1, true)], rates: broken }), /cache_write/);
  assert.equal(checkRates(rates), rates);
});

test('the board is written as four files, and a results folder with nothing in it is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'travelbench-board-'));
  const filled = join(root, 'filled');
  mkdirSync(filled);
  writeFileSync(join(filled, 'results.jsonl'), `${JSON.stringify(record('model-a', 'a.com', 1, true))}\n`);
  const { board, files } = writeBoard([filled], join(root, 'out'), { rates });
  assert.equal(board.rows[0].score, 100);
  assert.deepEqual(
    Object.values(files).map((file) => basename(file)),
    ['board.json', 'board.csv', 'board-runs.csv', 'board-tasks.csv']
  );
  for (const file of Object.values(files)) assert.ok(statSync(file).size > 0);
  assert.throws(() => writeBoard([filled, join(root, 'empty')], join(root, 'out')), /No results found in .*empty/);
  assert.throws(() => writeBoard([filled], join(root, 'out'), { setup: 'anchor-stealth' }), /No results for the setup/);
});
