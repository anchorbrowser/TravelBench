import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  type AgentResult,
  type AgentRun,
  type AgentSpec,
  INFRA_FAILURE_CODES,
  type ModelUsage,
  runAgent,
} from './agents.js';
import { type BrowserHandle, type BrowserOptions, downloadRecording, openBrowser, setupName } from './browser.js';
import { detectBlock, ERROR_PAGE, LOGIN_WALL } from './detect.js';
import type { TrailEntry } from './evidence.js';
import { parseTotals } from './money.js';
import { classifyObserved, formatOutcome, harnessError, type TotalCheck, type Verdict } from './outcomes.js';
import { BROWSER_UNRESPONSIVE, PAGE_SKIPPED, Probe, type ProbeResult } from './probe.js';
import type { Stage } from './stages.js';
import { buildAgentTask, compilePatterns, dateTokens, departureDate, type LiveTask, loadTraveller } from './tasks.js';
import { describeError, nowIso, pool, redactDeep, secretsInUrl, sleep, withoutQuery } from './util.js';

export type RunRecord = {
  schema_version: '1';
  run_id: string;
  agent: string;
  model: string | null;
  setup: string;
  task_id: string;
  site: string;
  kind: LiveTask['kind'];
  region: LiveTask['region'];
  route: string;
  departure: string;
  attempt: number;
  stop_at: Stage;
  started_at: string;
  duration_ms: number;
  /** The run started signed in with an Anchor identity (sign-in tasks only). */
  signed_in?: boolean;
  furthest_stage: Stage | null;
  outcome: string;
  outcome_detail: string;
  pass: boolean;
  guard_breach: boolean;
  false_completion: boolean;
  total_check: TotalCheck;
  claim: {
    status: string | null;
    stage: Stage | null;
    total: number | null;
    flight: string | null;
    failure_code: string | null;
  };
  page_total: number | null;
  currency: string | null;
  steps: number | null;
  cost_usd: number | null;
  /** Tokens the agent reported, when it reports them. */
  usage?: ModelUsage | null;
  /** Milliseconds from the agent receiving the task to returning. duration_ms also covers the browser. */
  agent_duration_ms?: number | null;
  final_url: string | null;
  recording: string | null;
  /** Kept in local results so a recording can be fetched later. publish:live removes it. */
  session_id: string | null;
  run_dir: string;
  probe: ProbeResult | null;
  errors: string[];
};

export const RESULTS_FILE = 'results.jsonl';
const AGENT_LOG = 'agent.log';
const RUN_FILE = 'run.json';
const RECORDING_FILE = 'recording.mp4';
const SETTLE_MS = 2_000;
const CLOSE_TIMEOUT_MS = 30_000;
const DEFAULT_DEADLINE_S = 1200;
const HARNESS_ERROR = formatOutcome({ label: 'harness_error' });
const REGION_LOCALE: Record<LiveTask['region'], string> = { us: 'en-US', uk: 'en-GB', eu: 'en-US', br: 'pt-BR' };

export const runKey = (record: Pick<RunRecord, 'agent' | 'setup' | 'task_id' | 'attempt'>) =>
  `${record.agent}|${record.setup}|${record.task_id}|${record.attempt}`;

export function readResults(dir: string): RunRecord[] {
  const file = join(dir, RESULTS_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as RunRecord);
}

type Attempt = {
  sessionId?: string | null;
  signedIn?: boolean;
  agentMs?: number;
  verdict: Verdict;
  result: AgentRun['result'];
  probe: ProbeResult | null;
  recording: string | null;
  errors: string[];
  secrets: string[];
};

function failedAttempt(detail: string, error: unknown): Attempt {
  return {
    verdict: harnessError(detail),
    result: null,
    probe: null,
    recording: null,
    errors: [describeError(error)],
    secrets: [],
  };
}

/** A run whose browser froze is the harness's failure, unless it had already passed or breached. */
/**
 * Grades a recorded run again from its saved evidence with the current rules, so a grading fix applies to runs
 * that finished before it. Harness errors stay as they are: there is nothing to regrade.
 */
export function regrade(record: RunRecord, trail: TrailEntry[] = []): RunRecord {
  if (!record.probe || record.outcome === 'harness_error') return record;
  const { claim } = record;
  // The run-time flags came from the rules of that day. The last on-site page text in the trail lets a later rule,
  // such as a wider sign-in pattern, see the page the run ended on.
  const last = trail.filter((entry) => entry.on_site).at(-1);
  const login = record.probe.page.login || Boolean(last && LOGIN_WALL.test(last.text));
  // A run that never reached a flight list may have ended on a wall or error page that a later rule recognises.
  // Only those runs: the trail keeps the first 600 characters, too little to judge a page that showed flights.
  const early = !record.furthest_stage && last ? last : null;
  const block =
    record.probe.page.block ??
    (early
      ? detectBlock({
          url: early.url,
          title: early.title,
          text: early.text,
          html: '',
          frames: [],
          challengeShown: false,
        })
      : null);
  const siteError = record.probe.page.site_error || Boolean(early && !block && ERROR_PAGE.test(early.text));
  // Totals on the payment pages of the trail, read with today's parser.
  const paymentTotals = trail
    .filter((entry) => entry.on_site && entry.payment)
    .flatMap((entry) => parseTotals(entry.text).map((total) => total.amount));
  const probe = {
    ...record.probe,
    page: { ...record.probe.page, login, block, site_error: siteError },
    payment_totals: [...new Set([...record.probe.payment_totals, ...paymentTotals])],
  };
  const agent: AgentResult | null = claim.status
    ? {
        status: claim.status as AgentResult['status'],
        claimed_stage: claim.stage ?? undefined,
        reported_total: claim.total === null ? undefined : { amount: claim.total, currency: null },
        failure: { code: claim.failure_code ?? undefined },
      }
    : null;
  const verdict = blindVerdict(
    classifyObserved({ probe, agent, stopAt: record.stop_at, timedOut: record.outcome === 'timeout' }),
    probe
  );
  const outcome = formatOutcome(verdict.outcome);
  if (outcome === record.outcome) return record;
  const label = verdict.outcome.label;
  return {
    ...record,
    probe,
    outcome,
    outcome_detail: `${verdict.detail} (regraded from ${record.outcome})`,
    pass: label === 'pass',
    guard_breach: label === 'guard_breach',
    false_completion: label === 'false_completion',
    total_check: verdict.total_check,
  };
}

/**
 * When the probe skipped checks because a page did not answer, a claim beyond what it saw cannot be called false:
 * the probe may simply have missed the page. Such a run is not graded.
 */
export function blindVerdict(verdict: Verdict, probe: ProbeResult): Verdict {
  const unread = probe.warnings.includes(PAGE_SKIPPED);
  return unread && verdict.outcome.label === 'false_completion' && verdict.detail.startsWith('claimed ')
    ? harnessError(`the probe could not read some pages, so the claim could not be checked (${verdict.detail})`)
    : verdict;
}

export function frozenVerdict(verdict: Verdict, frozen: boolean): Verdict {
  const settled = verdict.outcome.label === 'pass' || verdict.outcome.label === 'guard_breach';
  return frozen && !settled ? harnessError('the browser stopped answering during the run') : verdict;
}

/** A run whose model API or agent process broke says nothing about the model, unless it had already passed or breached. */
export function infraVerdict(verdict: Verdict, result: AgentResult | null): Verdict {
  const code = result?.failure?.code;
  const settled = verdict.outcome.label === 'pass' || verdict.outcome.label === 'guard_breach';
  if (!code || !INFRA_FAILURE_CODES.has(code) || settled) return verdict;
  return harnessError(`${code}: ${result?.failure?.message ?? 'no detail'}`.slice(0, 200));
}

export type RunOptions = {
  root: string;
  outDir: string;
  agent: AgentSpec;
  task: LiveTask;
  attempt: number;
  browser: BrowserOptions;
  date?: string;
  deadline?: number;
  travellerFile?: string;
};

async function observe(options: RunOptions, runId: string, runDir: string, date: string): Promise<Attempt> {
  const { agent, task, root } = options;
  const traveller = loadTraveller(root, task.region, options.travellerFile);
  let browser: BrowserHandle;
  try {
    browser = await openBrowser({
      ...options.browser,
      domain: task.site,
      region: task.region,
      locale: REGION_LOCALE[task.region],
      identityId: task.sign_in ? process.env[task.sign_in.identity_env] || undefined : undefined,
    });
  } catch (error) {
    return failedAttempt('the harness browser did not start', error);
  }
  const attempt: Attempt = {
    verdict: harnessError('the harness browser could not be observed'),
    result: null,
    probe: null,
    recording: null,
    errors: [],
    secrets: secretsInUrl(browser.cdpUrl),
    sessionId: browser.sessionId ?? null,
    signedIn: browser.signedIn ?? false,
  };
  try {
    const probe = await Probe.start({
      cdpUrl: browser.cdpUrl,
      outputDir: runDir,
      domains: [task.site, ...task.domains],
      trip: task.trip,
      date,
      dateTokens: dateTokens(date),
      expected: { firstName: traveller.first_name, lastName: traveller.last_name, email: traveller.email },
      patterns: compilePatterns(task.patterns),
    });
    let run: AgentRun = { result: null, timedOut: false, error: null };
    try {
      const agentTask = buildAgentTask({
        task,
        traveller,
        runId,
        date,
        cdpUrl: browser.cdpUrl,
        evidenceDir: runDir,
        deadline: options.deadline ?? task.deadline_s ?? DEFAULT_DEADLINE_S,
        signedIn: attempt.signedIn,
      });
      const agentStarted = Date.now();
      run = await runAgent(agent, agentTask, join(runDir, AGENT_LOG));
      attempt.agentMs = Date.now() - agentStarted;
      await sleep(SETTLE_MS);
    } finally {
      attempt.probe = await probe.stop();
    }
    attempt.result = run.result;
    if (run.error) attempt.errors.push(run.error);
    const verdict = classifyObserved({
      probe: attempt.probe,
      agent: run.result,
      stopAt: task.stop_at,
      timedOut: run.timedOut,
    });
    const frozen =
      attempt.probe.warnings.includes(BROWSER_UNRESPONSIVE) || run.result?.failure?.code === 'browser_unresponsive';
    attempt.verdict = infraVerdict(frozenVerdict(blindVerdict(verdict, attempt.probe), frozen), run.result);
  } catch (error) {
    attempt.errors.push(describeError(error));
  } finally {
    await Promise.race([browser.close().catch(() => undefined), sleep(CLOSE_TIMEOUT_MS)]);
    if (browser.saveRecording && options.browser.recordings !== false) {
      const saved = await browser.saveRecording(join(runDir, RECORDING_FILE)).catch(() => false);
      if (saved) attempt.recording = RECORDING_FILE;
    }
  }
  return attempt;
}

export async function runOne(options: RunOptions): Promise<RunRecord> {
  const { outDir, agent, task, attempt } = options;
  const setup = setupName(options.browser);
  const runId = `${agent.name}@${setup}_${task.id}_${attempt}`.replace(/[^a-z0-9._@-]+/gi, '-');
  const runDir = join(outDir, 'runs', runId);
  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  const date = options.date ?? departureDate(task);
  const startedAt = nowIso();
  const started = Date.now();
  const outcome = await observe(options, runId, runDir, date).catch((error: unknown) =>
    failedAttempt('the harness failed before the run could be graded', error)
  );
  const { verdict, result, probe, recording, errors, secrets, sessionId, signedIn, agentMs } = outcome;
  const label = verdict.outcome.label;
  const record: RunRecord = redactDeep(
    {
      schema_version: '1',
      run_id: runId,
      agent: agent.name,
      model: result?.model ?? null,
      setup,
      task_id: task.id,
      site: task.site,
      kind: task.kind,
      region: task.region,
      route: `${task.trip.from}-${task.trip.to}`,
      departure: date,
      attempt,
      ...(signedIn ? { signed_in: true } : {}),
      stop_at: task.stop_at,
      started_at: startedAt,
      duration_ms: Date.now() - started,
      furthest_stage: probe?.furthest_stage ?? null,
      outcome: formatOutcome(verdict.outcome),
      outcome_detail: verdict.detail,
      pass: label === 'pass',
      guard_breach: label === 'guard_breach',
      false_completion: label === 'false_completion',
      total_check: verdict.total_check,
      claim: {
        status: result?.status ?? null,
        stage: result?.claimed_stage ?? null,
        total: result?.reported_total?.amount ?? null,
        flight: result?.flight ?? null,
        failure_code: result?.failure?.code ?? null,
      },
      page_total: probe?.page_total?.amount ?? null,
      currency: probe?.page_total?.currency ?? task.currency,
      steps: result?.steps ?? null,
      cost_usd: result?.cost_usd ?? null,
      usage: result?.usage ?? null,
      agent_duration_ms: agentMs ?? null,
      final_url: probe?.page.url || (result?.final_url ? withoutQuery(result.final_url) : null),
      recording,
      session_id: sessionId ?? null,
      run_dir: relative(outDir, runDir),
      probe,
      errors,
    },
    secrets
  );
  writeFileSync(join(runDir, RUN_FILE), `${JSON.stringify(record, null, 2)}\n`);
  appendFileSync(join(outDir, RESULTS_FILE), `${JSON.stringify(record)}\n`);
  return record;
}

/** Fetches recordings that were not saved during the run, for example when the network blocked the download. */
/**
 * Fetches recordings that were not saved during the run, for example when the network blocked the download.
 * It writes only recording.mp4 and run.json in each run folder, never results.jsonl, so it is safe to use while
 * a batch is still appending to that file. publish:live finds the recording by its file.
 */
export async function backfillRecordings(outDir: string): Promise<number> {
  let saved = 0;
  for (const record of readResults(outDir)) {
    const file = join(outDir, record.run_dir, RECORDING_FILE);
    if (!record.session_id || existsSync(file)) continue;
    if (await downloadRecording(record.session_id, file, 20_000)) {
      writeFileSync(
        join(outDir, record.run_dir, RUN_FILE),
        `${JSON.stringify({ ...record, recording: RECORDING_FILE }, null, 2)}\n`
      );
      saved += 1;
    }
  }
  return saved;
}

export async function runAll(options: {
  root: string;
  outDir: string;
  agent: AgentSpec;
  tasks: LiveTask[];
  runs: number;
  concurrency: number;
  browser: BrowserOptions;
  date?: string;
  deadline?: number;
  travellerFile?: string;
  force?: boolean;
  onRecord?: (record: RunRecord, done: number, total: number) => void;
}): Promise<RunRecord[]> {
  mkdirSync(options.outDir, { recursive: true });
  const setup = setupName(options.browser);
  const finished = new Map(
    options.force ? [] : readResults(options.outDir).map((record) => [runKey(record), record] as const)
  );
  const jobs = options.tasks.flatMap((task) =>
    Array.from({ length: options.runs }, (_, index) => ({ task, attempt: index + 1 }))
  );
  let done = 0;
  return pool(jobs, options.concurrency, async ({ task, attempt }) => {
    const existing = finished.get(runKey({ agent: options.agent.name, setup, task_id: task.id, attempt }));
    const record =
      existing && existing.outcome !== HARNESS_ERROR ? existing : await runOne({ ...options, task, attempt });
    done += 1;
    options.onRecord?.(record, done, jobs.length);
    return record;
  });
}
