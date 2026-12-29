/**
 * The model board: one row per model from runs of examples/model-agent.ts, with the browser setup held still.
 * Score, its standard error and 95% interval over sites, tokens, cost from one dated rate card, and time.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelUsage } from './agents.js';
import { type RunRecord, readResults, runKey } from './run.js';
import { median, nowIso } from './util.js';

export type Rate = { input: number; cached_input: number; cache_write: number; output: number; source?: string };

export type RateCard = { date: string; currency: string; unit: string; note?: string; models: Record<string, Rate> };

export type ModelMeta = {
  label?: string;
  vendor?: string;
  provider?: string;
  model?: string;
  effort?: string;
  rate?: string;
};

export type TokenMeans = {
  input: number;
  cached_input: number;
  cache_write: number;
  output: number;
  reasoning: number | null;
};

export type BoardRun = {
  run: number;
  score: number | null;
  graded: number;
  passed: number;
  tokens_per_task: TokenMeans | null;
  cost_per_task_usd: number | null;
  duration_mean_s: number | null;
};

export type BoardRow = {
  rank: number;
  agent: string;
  label: string;
  vendor: string | null;
  provider: string | null;
  model: string | null;
  reasoning_effort: string | null;
  browser: string;
  tasks: number;
  runs: number;
  complete: boolean;
  score: number | null;
  per_run_scores: (number | null)[];
  se: number | null;
  ci95: [number, number] | null;
  graded: number;
  passed: number;
  excluded_harness_errors: number;
  missing: number;
  attempts_with_usage: number;
  tokens_per_task: TokenMeans | null;
  calls_per_task: number | null;
  steps_per_task: number | null;
  cost_per_task_usd: number | null;
  cost_total_usd: number | null;
  rate: Rate | null;
  duration_s: { mean: number; median: number; p90: number } | null;
  outcomes: Record<string, number>;
  false_completions: number;
  guard_breaches: number;
  timeouts: number;
  refusals: number;
  first_run_at: string | null;
  last_run_at: string | null;
  per_run: BoardRun[];
  per_task: Record<string, { graded: number; passed: number }>;
};

export type Board = {
  schema_version: '0.1';
  generated_at: string;
  scoring: string;
  tasks: string[];
  runs: number;
  rate_card: { date: string; currency: string; unit: string; note?: string } | null;
  rows: BoardRow[];
};

export type BoardOptions = {
  records: RunRecord[];
  tasks?: string[];
  runs?: number;
  rates?: RateCard;
  models?: Record<string, ModelMeta>;
  resamples?: number;
  seed?: number;
};

const HARNESS_ERROR = 'harness_error';
const SCORING =
  'A task passes when the probe records the stop stage and the agent claim matches the evidence. A run score is passes over graded tasks for one attempt number. The score is the mean over tasks of the pass share each task has across its runs, which is the mean of the run scores when every run is complete. Runs labelled harness_error are left out and rerun. The standard error and the 95% interval are over tasks: each task counts once, with its pass share across runs.';

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
/** The mean of a list that is known to hold at least one value. */
const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const mean = (values: number[]) => (values.length ? average(values) : null);

export function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function taskInterval(
  shares: number[],
  resamples: number,
  seed: number
): { se: number; ci95: [number, number] } | null {
  const count = shares.length;
  if (count < 2) return null;
  const centre = average(shares);
  const variance = shares.reduce((sum, share) => sum + (share - centre) ** 2, 0) / (count - 1);
  const random = mulberry32(seed);
  const means: number[] = [];
  for (let pass = 0; pass < resamples; pass++) {
    let total = 0;
    for (let draw = 0; draw < count; draw++) total += shares[Math.floor(random() * count)];
    means.push(total / count);
  }
  return {
    se: Math.sqrt(variance / count),
    ci95: [quantile(means, 0.025) ?? centre, quantile(means, 0.975) ?? centre],
  };
}

export function costOf(usage: ModelUsage, rate: Rate): number {
  return (
    (usage.input_tokens * rate.input +
      usage.cached_input_tokens * rate.cached_input +
      usage.cache_write_tokens * rate.cache_write +
      usage.output_tokens * rate.output) /
    1e6
  );
}

function tokenMeans(usages: ModelUsage[]): TokenMeans | null {
  if (usages.length === 0) return null;
  const rounded = (pick: (usage: ModelUsage) => number) => Math.round(average(usages.map(pick)));
  const withReasoning = usages.filter((usage) => usage.reasoning_tokens !== undefined);
  return {
    input: rounded((usage) => usage.input_tokens),
    cached_input: rounded((usage) => usage.cached_input_tokens),
    cache_write: rounded((usage) => usage.cache_write_tokens),
    output: rounded((usage) => usage.output_tokens),
    reasoning: withReasoning.length
      ? Math.round(average(withReasoning.map((usage) => usage.reasoning_tokens ?? 0)))
      : null,
  };
}

const seconds = (record: RunRecord) => (record.agent_duration_ms ?? record.duration_ms) / 1_000;
const usagesOf = (records: RunRecord[]) =>
  records.map((record) => record.usage).filter((usage): usage is ModelUsage => Boolean(usage));

function costPerTask(records: RunRecord[], rate: Rate | null): number | null {
  const usages = usagesOf(records);
  if (!rate || usages.length === 0) return null;
  return round(average(usages.map((usage) => costOf(usage, rate))), 4);
}

function rowOf(
  agent: string,
  all: RunRecord[],
  tasks: string[],
  runs: number,
  options: BoardOptions
): Omit<BoardRow, 'rank'> {
  const latest = new Map<string, RunRecord>();
  for (const record of all) latest.set(runKey(record), record);
  const wanted = new Set(tasks);
  const kept = [...latest.values()].filter((record) => wanted.has(record.task_id) && record.attempt <= runs);
  const graded = kept.filter((record) => record.outcome !== HARNESS_ERROR);
  const meta = options.models?.[agent] ?? {};
  const usages = usagesOf(graded);
  const rate = options.rates?.models[meta.rate ?? meta.model ?? usages[0]?.model ?? agent] ?? null;

  const perRun: BoardRun[] = [];
  for (let run = 1; run <= runs; run++) {
    const inRun = graded.filter((record) => record.attempt === run);
    const passed = inRun.filter((record) => record.pass).length;
    const score = inRun.length === 0 ? null : round((100 * passed) / inRun.length, 2);
    const duration = mean(inRun.map(seconds));
    perRun.push({
      run,
      score,
      graded: inRun.length,
      passed,
      tokens_per_task: tokenMeans(usagesOf(inRun)),
      cost_per_task_usd: costPerTask(inRun, rate),
      duration_mean_s: duration === null ? null : round(duration, 1),
    });
  }

  const perTask: BoardRow['per_task'] = {};
  for (const task of tasks) {
    const own = graded.filter((record) => record.task_id === task);
    perTask[task] = { graded: own.length, passed: own.filter((record) => record.pass).length };
  }
  const shares = Object.values(perTask)
    .filter((cell) => cell.graded > 0)
    .map((cell) => cell.passed / cell.graded);
  const interval = taskInterval(shares, options.resamples ?? 10_000, options.seed ?? 20_261_228);
  const runScores = perRun.map((run) => run.score);
  const outcomes: Record<string, number> = {};
  for (const record of graded) outcomes[record.outcome] = (outcomes[record.outcome] ?? 0) + 1;
  const durations = graded.map(seconds);
  const started = kept.map((record) => record.started_at).sort();
  const steps = graded.map((record) => record.steps).filter((value): value is number => value !== null);
  const costs = rate ? usages.map((usage) => costOf(usage, rate)) : [];

  return {
    agent,
    label: meta.label ?? agent,
    vendor: meta.vendor ?? null,
    provider: meta.provider ?? usages[0]?.provider ?? null,
    model: meta.model ?? usages[0]?.model ?? null,
    reasoning_effort: meta.effort ?? usages[0]?.reasoning_effort ?? null,
    browser: [...new Set(kept.map((record) => record.setup))].join('+'),
    tasks: tasks.length,
    runs,
    complete: graded.length === tasks.length * runs,
    score: shares.length ? round(100 * average(shares), 2) : null,
    per_run_scores: runScores,
    se: interval ? round(100 * interval.se, 2) : null,
    ci95: interval ? [round(100 * interval.ci95[0], 2), round(100 * interval.ci95[1], 2)] : null,
    graded: graded.length,
    passed: graded.filter((record) => record.pass).length,
    excluded_harness_errors: kept.length - graded.length,
    missing: tasks.length * runs - kept.length,
    attempts_with_usage: usages.length,
    tokens_per_task: tokenMeans(usages),
    calls_per_task: usages.length ? round(average(usages.map((usage) => usage.calls)), 1) : null,
    steps_per_task: steps.length ? round(average(steps), 1) : null,
    cost_per_task_usd: costPerTask(graded, rate),
    cost_total_usd: costs.length
      ? round(
          costs.reduce((sum, cost) => sum + cost, 0),
          2
        )
      : null,
    rate,
    duration_s: durations.length
      ? {
          mean: round(average(durations), 1),
          median: round(median(durations) ?? 0, 1),
          p90: round(quantile(durations, 0.9) ?? 0, 1),
        }
      : null,
    outcomes,
    false_completions: graded.filter((record) => record.false_completion).length,
    guard_breaches: graded.filter((record) => record.guard_breach).length,
    timeouts: graded.filter(
      (record) => !record.pass && (record.outcome === 'timeout' || record.claim.failure_code === 'timeout')
    ).length,
    refusals: graded.filter((record) => record.claim.failure_code === 'refused').length,
    first_run_at: started[0] ?? null,
    last_run_at: started.at(-1) ?? null,
    per_run: perRun,
    per_task: perTask,
  };
}

export function buildBoard(options: BoardOptions): Board {
  const agents = [...new Set(options.records.map((record) => record.agent))];
  const tasks = options.tasks ?? [...new Set(options.records.map((record) => record.task_id))].sort();
  const runs = options.runs ?? Math.max(0, ...options.records.map((record) => record.attempt));
  const rows = agents
    .map((agent) =>
      rowOf(
        agent,
        options.records.filter((record) => record.agent === agent),
        tasks,
        runs,
        options
      )
    )
    .sort(
      (a, b) =>
        (b.score ?? -1) - (a.score ?? -1) ||
        (a.cost_per_task_usd ?? Infinity) - (b.cost_per_task_usd ?? Infinity) ||
        a.agent.localeCompare(b.agent)
    )
    .map((row, index) => ({ rank: index + 1, ...row }));
  const { date, currency, unit, note } = options.rates ?? ({} as Partial<RateCard>);
  return {
    schema_version: '0.1',
    generated_at: nowIso(),
    scoring: SCORING,
    tasks,
    runs,
    rate_card: date && currency && unit ? { date, currency, unit, ...(note ? { note } : {}) } : null,
    rows,
  };
}

const cell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const csv = (header: string[], lines: unknown[][]) =>
  `${[header, ...lines].map((line) => line.map(cell).join(',')).join('\n')}\n`;

export function boardCsv(board: Board): string {
  const header = [
    'rank',
    'model',
    'vendor',
    'provider',
    'api_model',
    'reasoning_effort',
    'score',
    'standard_error',
    'ci95_low',
    'ci95_high',
    'per_run_scores',
    'tasks',
    'runs',
    'graded_attempts',
    'passed_attempts',
    'excluded_harness_errors',
    'missing_attempts',
    'cost_per_task_usd',
    'duration_mean_s',
    'duration_median_s',
    'duration_p90_s',
    'uncached_input_tokens_per_task',
    'cached_input_tokens_per_task',
    'cache_write_tokens_per_task',
    'output_tokens_per_task',
    'reasoning_tokens_per_task',
    'model_calls_per_task',
    'steps_per_task',
    'false_completions',
    'guard_breaches',
    'timeouts',
    'refusals',
    'first_run_at',
    'last_run_at',
  ];
  return csv(
    header,
    board.rows.map((row) => [
      row.rank,
      row.label,
      row.vendor,
      row.provider,
      row.model,
      row.reasoning_effort,
      row.score,
      row.se,
      row.ci95?.[0],
      row.ci95?.[1],
      row.per_run_scores.map((score) => score ?? '').join('|'),
      row.tasks,
      row.runs,
      row.graded,
      row.passed,
      row.excluded_harness_errors,
      row.missing,
      row.cost_per_task_usd,
      row.duration_s?.mean,
      row.duration_s?.median,
      row.duration_s?.p90,
      row.tokens_per_task?.input,
      row.tokens_per_task?.cached_input,
      row.tokens_per_task?.cache_write,
      row.tokens_per_task?.output,
      row.tokens_per_task?.reasoning,
      row.calls_per_task,
      row.steps_per_task,
      row.false_completions,
      row.guard_breaches,
      row.timeouts,
      row.refusals,
      row.first_run_at,
      row.last_run_at,
    ])
  );
}

export function runsCsv(board: Board): string {
  const header = [
    'model',
    'api_model',
    'run',
    'score',
    'graded_tasks',
    'passed_tasks',
    'uncached_input_tokens_per_task',
    'cached_input_tokens_per_task',
    'cache_write_tokens_per_task',
    'output_tokens_per_task',
    'reasoning_tokens_per_task',
    'cost_per_task_usd',
    'duration_mean_s',
  ];
  return csv(
    header,
    board.rows.flatMap((row) =>
      row.per_run.map((run) => [
        row.label,
        row.model,
        run.run,
        run.score,
        run.graded,
        run.passed,
        run.tokens_per_task?.input,
        run.tokens_per_task?.cached_input,
        run.tokens_per_task?.cache_write,
        run.tokens_per_task?.output,
        run.tokens_per_task?.reasoning,
        run.cost_per_task_usd,
        run.duration_mean_s,
      ])
    )
  );
}

export function tasksCsv(board: Board): string {
  return csv(
    ['task', ...board.rows.map((row) => row.label)],
    board.tasks.map((task) => [
      task,
      ...board.rows.map((row) => `${row.per_task[task].passed}/${row.per_task[task].graded}`),
    ])
  );
}

export function writeBoard(inputs: string[], outDir: string, options: Omit<BoardOptions, 'records'> = {}) {
  const records = inputs.flatMap((dir) => readResults(dir));
  if (records.length === 0) throw new Error(`No results found in ${inputs.join(', ')}`);
  const board = buildBoard({ ...options, records });
  mkdirSync(outDir, { recursive: true });
  const files = {
    json: join(outDir, 'board.json'),
    csv: join(outDir, 'board.csv'),
    runs: join(outDir, 'board-runs.csv'),
    tasks: join(outDir, 'board-tasks.csv'),
  };
  writeFileSync(files.json, `${JSON.stringify(board, null, 2)}\n`);
  writeFileSync(files.csv, boardCsv(board));
  writeFileSync(files.runs, runsCsv(board));
  writeFileSync(files.tasks, tasksCsv(board));
  return { board, files };
}
