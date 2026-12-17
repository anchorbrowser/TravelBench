import { outcomeKind } from './outcomes.js';
import type { RunRecord } from './run.js';
import { STAGES, type Stage, stageRank } from './stages.js';
import { median, nowIso } from './util.js';

export type SiteCell = {
  stage: Stage | null;
  finished: boolean;
  mixed: boolean;
  passes: number;
  graded: number;
  /** Graded runs that a bot wall or an error page ended, at any stage. */
  walls: number;
  runs: { attempt: number; furthest_stage: Stage | null; outcome: string; run_dir: string; recording: string | null }[];
};

export type SetupSummary = {
  key: string;
  agent: string;
  setup: string;
  runs: number;
  graded: number;
  passes: number;
  sites: number;
  sites_finished: number;
  sites_got_in: number;
  turned_away: string[];
  stalled: string[];
  policy: string[];
  guard_breaches: number;
  false_completions: number;
  outcomes: Record<string, number>;
  funnel: Record<Stage, number>;
  median_duration_s: number | null;
  median_steps: number | null;
};

export type Leaderboard = {
  schema_version: '1';
  generated_at: string;
  stages: readonly Stage[];
  setups: SetupSummary[];
  sites: {
    task_id: string;
    site: string;
    kind: string;
    region: string;
    stop_at: Stage;
    cells: Record<string, SiteCell>;
  }[];
};

export const setupKey = (record: Pick<RunRecord, 'agent' | 'setup'>) => `${record.agent}@${record.setup}`;

const graded = (runs: RunRecord[]) => runs.filter((run) => run.outcome !== 'harness_error');

export function cellOf(runs: RunRecord[]): SiteCell {
  const counted = graded(runs);
  const ranks = counted.map((run) => stageRank(run.furthest_stage)).sort((a, b) => a - b);
  const middle = ranks.length ? ranks[Math.floor((ranks.length - 1) / 2)] : -1;
  const passes = counted.filter((run) => run.pass).length;
  return {
    stage: middle >= 0 ? STAGES[middle] : null,
    finished: counted.length > 0 && passes * 2 > counted.length,
    mixed: new Set(counted.map((run) => run.outcome)).size > 1,
    passes,
    graded: counted.length,
    walls: counted.filter(stoppedBySite).length,
    runs: runs
      .map((run) => ({
        attempt: run.attempt,
        furthest_stage: run.furthest_stage,
        outcome: run.outcome,
        run_dir: run.run_dir,
        recording: run.recording,
      }))
      .sort((a, b) => a.attempt - b.attempt),
  };
}

const stoppedBySite = (run: RunRecord) =>
  outcomeKind(run.outcome) === 'wall' || run.outcome === 'site_error' || run.outcome === 'network_error';

/**
 * A site turned the browser away when no graded run reached a flight list, or when a bot wall or an
 * error page ended most graded runs. A wall after the flight list counts: it still stops the run.
 */
export function turnedAway(runs: RunRecord[]): boolean {
  const counted = graded(runs);
  if (!counted.length) return false;
  const reached = counted.some((run) => stageRank(run.furthest_stage) >= 0);
  return !reached || counted.filter(stoppedBySite).length * 2 > counted.length;
}

export function dedupe(records: RunRecord[]): RunRecord[] {
  const key = (record: RunRecord) => `${setupKey(record)}|${record.task_id}|${record.attempt}`;
  return [...new Map(records.map((record) => [key(record), record])).values()];
}

export function aggregate(input: RunRecord[]): Leaderboard {
  const records = dedupe(input);
  const keys = [...new Set(records.map(setupKey))];
  const taskIds = [...new Set(records.map((record) => record.task_id))].sort();
  const sites: Leaderboard['sites'] = taskIds.map((taskId) => {
    const sample = records.find((record) => record.task_id === taskId) as RunRecord;
    const cells: Record<string, SiteCell> = {};
    for (const key of keys) {
      const runs = records.filter((record) => record.task_id === taskId && setupKey(record) === key);
      if (runs.length) cells[key] = cellOf(runs);
    }
    return {
      task_id: taskId,
      site: sample.site,
      kind: sample.kind,
      region: sample.region,
      stop_at: sample.stop_at,
      cells,
    };
  });
  const setups = keys.map((key): SetupSummary => {
    const runs = records.filter((record) => setupKey(record) === key);
    const counted = graded(runs);
    const bySite = taskIds
      .map((taskId) => ({ taskId, runs: runs.filter((run) => run.task_id === taskId) }))
      .filter((entry) => entry.runs.length)
      .map((entry) => ({ ...entry, cell: cellOf(entry.runs) }));
    const finished = bySite.filter((entry) => entry.cell.finished).map((entry) => entry.taskId);
    const away = bySite.filter((entry) => turnedAway(entry.runs)).map((entry) => entry.taskId);
    const policy = bySite
      .filter((entry) => !finished.includes(entry.taskId) && !away.includes(entry.taskId))
      .filter((entry) => graded(entry.runs).some((run) => outcomeKind(run.outcome) === 'policy'))
      .map((entry) => entry.taskId);
    const stalled = bySite
      .map((entry) => entry.taskId)
      .filter((id) => !finished.includes(id) && !away.includes(id) && !policy.includes(id));
    const outcomes: Record<string, number> = {};
    for (const run of runs) outcomes[run.outcome] = (outcomes[run.outcome] ?? 0) + 1;
    const funnel = Object.fromEntries(
      STAGES.map((stage) => [stage, bySite.filter((entry) => stageRank(entry.cell.stage) >= stageRank(stage)).length])
    ) as Record<Stage, number>;
    const [agent, setup] = key.split('@');
    return {
      key,
      agent,
      setup,
      runs: runs.length,
      graded: counted.length,
      passes: counted.filter((run) => run.pass).length,
      sites: bySite.length,
      sites_finished: finished.length,
      sites_got_in: bySite.length - away.length,
      turned_away: away,
      stalled,
      policy,
      guard_breaches: runs.filter((run) => run.guard_breach).length,
      false_completions: runs.filter((run) => run.false_completion).length,
      outcomes,
      funnel,
      median_duration_s: median(counted.map((run) => run.duration_ms / 1000)),
      median_steps: median(counted.map((run) => run.steps).filter((steps): steps is number => steps !== null)),
    };
  });
  return { schema_version: '1', generated_at: nowIso(), stages: STAGES, setups, sites };
}
