import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelUsage } from '../src/live/agents.js';
import {
  boardCsv,
  buildBoard,
  costOf,
  quantile,
  type RateCard,
  runsCsv,
  taskInterval,
  tasksCsv,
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
    record('model-a', 'c.com', 1, true),
  ];
  const [row] = buildBoard({ records, tasks, runs: 3, resamples: 200 }).rows;
  assert.deepEqual(row.per_run_scores, [100, 0, 0]);
  // Each site passed one of its two graded runs, so the score and its interval agree on 50.
  assert.equal(row.score, 50);
  assert.equal(row.se, 0);
  assert.deepEqual(row.ci95, [50, 50]);
  assert.equal(row.graded, 4);
  assert.equal(row.excluded_harness_errors, 1);
  assert.equal(row.missing, 1);
  assert.equal(row.complete, false);
  assert.equal(row.refusals, 1);
  assert.equal(row.timeouts, 1);
  assert.equal(row.per_task['c.com'], undefined);
  assert.equal(row.attempts_with_usage, 4);
});
