import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { goal, type Result } from './grader.js';
import { loadAgent as loadLiveAgent } from './live/agents.js';
import { type ModelMeta, type RateCard, writeBoard } from './live/board.js';
import type { BrowserBackend, BrowserOptions } from './live/browser.js';
import { frontDoor, writeFrontDoorSummary } from './live/frontdoor.js';
import { writeLiveReport } from './live/report.js';
import { backfillRecordings, readResults, runAll } from './live/run.js';
import { buildGoal, departureDate, loadTasks } from './live/tasks.js';
import { readJson } from './live/util.js';
import { writeReport } from './report.js';
import { type Agent, agentSchema, builtin, errorMessage, run } from './run.js';
import { selftest } from './selftest.js';
import { scenarios } from './tasks.js';

const root = resolve(import.meta.dirname, '..');

const usage = `pnpm bench <command>

Live track: real airline and travel sites, any agent, graded from the browser, stops at payment.
  live run         --agent FILE [--label NAME] [--site all|ID[,ID]] [--runs 3] [--concurrency 1]
                   [--browser anchor|local|cdp] [--anchor-config configs/anchor/stealth.json]
                   [--deadline 1200] [--date YYYY-MM-DD] [--traveller FILE] [--force] [--headed]
  live front-door  [--site all] [--browser ...] [--anchor-config ...]  (opens each start page once, no agent)
  live report      --in DIR[,DIR] --out DIR
  live board       --in DIR[,DIR] --out DIR [--models FILE] [--rates FILE] [--runs N] [--setup NAME]
                   (one row per model: score, interval, tokens, cost and time. --runs defaults to the
                   most runs seen. --setup picks one browser setup when the results hold several)
  live recordings  --in DIR[,DIR]  (fetch Anchor recordings a run could not save)
  live validate    List the live tasks and their next departure dates

Simulator: a fictional airline with fixed fares, for repeatable fare-rule checks.
  validate         List validated simulations and live tasks
  selftest         Run local browser checks, including the command adapter
  run              [--agent reference|headline|config.json]... [--task ID] [--runs 3] [--deadline 120]
                   [--handoff simulated|live-view] [--browser local|cdp] (set FLIGHT_BENCH_CDP_URL for cdp)

The live track defaults to an Anchor session with configs/anchor/stealth.json when ANCHORBROWSER_API_KEY is set,
and to local Chromium otherwise. All commands except validate take --out NEW_DIRECTORY.`;

type Values = Record<string, string | boolean | undefined>;

async function loadSimAgent(value: string): Promise<Agent> {
  if (value === 'reference' || value === 'headline') return builtin(value);
  const config = agentSchema.parse(JSON.parse(await readFile(value, 'utf8')));
  if (['reference', 'headline'].includes(config.name)) throw new Error(`Reserved agent name: ${config.name}`);
  return config;
}

function liveBrowser(values: Values): BrowserOptions {
  const fallback: BrowserBackend = process.env.ANCHORBROWSER_API_KEY ? 'anchor' : 'local';
  const backend = (values.browser ?? fallback) as BrowserBackend;
  if (!['anchor', 'local', 'cdp'].includes(backend)) throw new Error('Expected --browser anchor, local or cdp');
  const config = values['anchor-config'] ?? join(root, 'configs/anchor/stealth.json');
  return {
    backend,
    anchorConfig: backend === 'anchor' ? resolve(String(config)) : undefined,
    headed: Boolean(values.headed),
    cdpUrl: String(values['cdp-url'] ?? process.env.TRAVELBENCH_CDP_URL ?? '') || undefined,
    anchorDomain: process.env.TRAVELBENCH_ANCHOR_DOMAIN !== 'off',
    recordings: process.env.TRAVELBENCH_RECORDINGS !== 'off',
  };
}

function positiveInt(value: unknown, fallback: number, max: number, name: string) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) throw new Error(`Expected --${name} 1–${max}`);
  return number;
}

async function live(sub: string, values: Values) {
  if (sub === 'validate') {
    for (const task of loadTasks(root)) {
      const date = departureDate(task);
      console.log(`${task.id} (${task.kind}, ${task.region}, stop at ${task.stop_at}): ${buildGoal(task, date)}`);
    }
    return;
  }
  const inputs = String(values.in ?? '')
    .split(',')
    .map((dir) => dir.trim())
    .filter(Boolean);
  if (sub === 'recordings') {
    for (const dir of inputs) {
      console.log(`${dir}: ${await backfillRecordings(resolve(dir))} recordings saved`);
    }
    return;
  }
  if (sub === 'report') {
    if (!inputs.length || !values.out) throw new Error('live report needs --in DIR[,DIR] and --out DIR');
    const out = resolve(String(values.out));
    await mkdir(out, { recursive: true });
    const board = writeLiveReport(
      out,
      inputs.flatMap((dir) => readResults(resolve(dir)))
    );
    console.log(`${board.setups.length} agent setups · ${join(out, 'report.html')}`);
    return;
  }
  if (sub === 'board') {
    if (!inputs.length || !values.out) throw new Error('live board needs --in DIR[,DIR] and --out DIR');
    const { board, files } = writeBoard(
      inputs.map((dir) => resolve(dir)),
      resolve(String(values.out)),
      {
        tasks: loadTasks(root).map((task) => task.id),
        runs: values.runs === undefined ? undefined : positiveInt(values.runs, 3, 10, 'runs'),
        setup: values.setup === undefined ? undefined : String(values.setup),
        models:
          values.models === undefined ? undefined : readJson<Record<string, ModelMeta>>(resolve(String(values.models))),
        rates: values.rates === undefined ? undefined : readJson<RateCard>(resolve(String(values.rates))),
      }
    );
    for (const row of board.rows) {
      const interval = row.ci95 ? ` (95% ${row.ci95[0]} to ${row.ci95[1]})` : '';
      const cost = row.cost_per_task_usd === null ? 'no cost' : `$${row.cost_per_task_usd}/task`;
      const time = row.duration_s ? `${row.duration_s.mean}s/task` : 'no time';
      const unscored = row.tasks - row.tasks_graded;
      const gaps = row.complete
        ? ''
        : `, incomplete: ${row.excluded_harness_errors} harness errors, ${row.missing} missing${unscored ? `, ${unscored} tasks with no graded run` : ''}`;
      console.log(`${row.rank ?? '-'}. ${row.label}: ${row.score ?? 'no score'}${interval}, ${cost}, ${time}${gaps}`);
    }
    console.log(Object.values(files).join('\n'));
    return;
  }
  const tasks = loadTasks(root, values.site === undefined ? 'all' : String(values.site));
  const browser = liveBrowser(values);
  const concurrency = positiveInt(values.concurrency, 1, 10, 'concurrency');
  const out = resolve(String(values.out ?? join(root, 'results', `live-${sub}-${Date.now()}`)));
  await mkdir(out, { recursive: true });
  if (sub === 'front-door') {
    writeFrontDoorSummary(out, await frontDoor({ tasks, browser, outDir: out, concurrency }));
    return;
  }
  if (!values.agent) throw new Error('live run needs --agent FILE, for example examples/agents/reference.json');
  const agent = loadLiveAgent(String(values.agent), root);
  if (values.label !== undefined) {
    // One agent file can stand for several rows, for example one model each, when every row has its own name.
    const label = String(values.label);
    if (!/^[a-z0-9][a-z0-9._@-]*$/i.test(label))
      throw new Error('Expected --label to be a short name made of letters, digits, ".", "_", "-" or "@"');
    agent.name = label;
  }
  const runs = positiveInt(values.runs, 3, 10, 'runs');
  const deadline = values.deadline === undefined ? undefined : positiveInt(values.deadline, 1200, 3600, 'deadline');
  if (values.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(values.date))) {
    throw new Error('Expected --date YYYY-MM-DD');
  }
  const where = browser.anchorConfig ? `anchor (${browser.anchorConfig.split('/').pop()})` : browser.backend;
  console.log(`${agent.name} on ${where} · ${tasks.length} sites × ${runs} runs`);
  const records = await runAll({
    root,
    outDir: out,
    agent,
    tasks,
    runs,
    concurrency,
    browser,
    date: values.date === undefined ? undefined : String(values.date),
    deadline,
    travellerFile: values.traveller === undefined ? undefined : resolve(String(values.traveller)),
    force: Boolean(values.force),
    onRecord: (record, done, total) =>
      console.log(
        `[${done}/${total}] ${record.site} #${record.attempt} · ${record.outcome} · ${record.furthest_stage ?? 'start'}`
      ),
  });
  writeLiveReport(out, readResults(out));
  console.log(`${records.length} runs · ${join(out, 'report.html')}`);
  if (records.length > 0 && records.every((record) => record.outcome === 'harness_error')) process.exitCode = 1;
}

const LIVE_OPTIONS: Record<string, string[]> = {
  validate: [],
  report: ['in', 'out'],
  board: ['in', 'out', 'models', 'rates', 'runs'],
  recordings: ['in'],
  'front-door': ['site', 'browser', 'anchor-config', 'cdp-url', 'concurrency', 'out', 'headed'],
  run: [
    'agent',
    'label',
    'site',
    'runs',
    'browser',
    'anchor-config',
    'cdp-url',
    'concurrency',
    'deadline',
    'date',
    'traveller',
    'force',
    'headed',
    'out',
  ],
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      agent: { type: 'string', multiple: true },
      label: { type: 'string' },
      task: { type: 'string' },
      runs: { type: 'string' },
      deadline: { type: 'string' },
      handoff: { type: 'string' },
      browser: { type: 'string' },
      'anchor-config': { type: 'string' },
      'cdp-url': { type: 'string' },
      concurrency: { type: 'string' },
      site: { type: 'string' },
      date: { type: 'string' },
      traveller: { type: 'string' },
      force: { type: 'boolean' },
      headed: { type: 'boolean' },
      in: { type: 'string' },
      setup: { type: 'string' },
      models: { type: 'string' },
      rates: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const [command, sub] = positionals;
  if (values.help || !command) return console.log(usage);
  if (command === 'live') {
    if (!sub || !LIVE_OPTIONS[sub] || positionals.length !== 2) throw new Error(usage);
    for (const key of Object.keys(values)) {
      if (!LIVE_OPTIONS[sub].includes(key)) throw new Error(`Unexpected --${key} for live ${sub}`);
    }
    if ((values.agent?.length ?? 0) > 1) throw new Error('live run takes one --agent; run it again for another agent');
    return live(sub, { ...values, agent: values.agent?.[0] });
  }
  if (positionals.length !== 1 || !['validate', 'run', 'selftest'].includes(command)) throw new Error(usage);
  const allowed = {
    validate: [],
    selftest: ['out'],
    run: ['out', 'browser', 'agent', 'task', 'runs', 'deadline', 'handoff'],
  } as Record<string, string[]>;
  for (const key of Object.keys(values)) {
    if (!allowed[command].includes(key)) throw new Error(`Unexpected --${key} for ${command}`);
  }
  if (command === 'validate') {
    for (const { trip } of scenarios) console.log(`${trip.id}: ${goal(trip)}`);
    console.log(`${scenarios.length} simulations validated.`);
    const tasks = loadTasks(root);
    console.log(`${tasks.length} live tasks validated: ${tasks.map((task) => task.id).join(', ')}`);
    return;
  }
  const browser = values.browser ?? 'local';
  if (browser !== 'local' && browser !== 'cdp') throw new Error('Expected --browser local or cdp');
  if (browser === 'cdp' && !process.env.FLIGHT_BENCH_CDP_URL) throw new Error('Missing FLIGHT_BENCH_CDP_URL');

  const tasks = scenarios.filter(({ trip }) => values.task === undefined || trip.id === values.task);
  if (!tasks.length) throw new Error('Unknown task. See pnpm bench validate');
  const handoff = values.handoff ?? 'simulated';
  if (handoff !== 'simulated' && handoff !== 'live-view') throw new Error('Expected --handoff simulated or live-view');
  if (handoff === 'live-view' && (browser !== 'cdp' || !tasks.some(({ trip }) => trip.travellerIdRequired))) {
    throw new Error('Live View requires --browser cdp and a task with a traveller ID step');
  }
  const agents = await Promise.all((values.agent ?? ['reference']).map(loadSimAgent));
  if (new Set(agents.map((agent) => agent.name)).size !== agents.length) throw new Error('Duplicate agent name');
  const repeats = Number(values.runs ?? 3);
  const deadline = Number(values.deadline ?? 120);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 100) throw new Error('Expected --runs 1–100');
  if (!Number.isInteger(deadline) || deadline < 1 || deadline > 3600)
    throw new Error('Expected --deadline 1–3600 seconds');

  const out = resolve(values.out ?? join(root, 'results', `${command}-${Date.now()}`));
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out);
  if (command === 'selftest') return selftest(out);

  const results: Result[] = [];
  await writeFile(
    join(out, 'manifest.json'),
    JSON.stringify(
      {
        track: 'simulation',
        startedAt: new Date().toISOString(),
        browser,
        handoff,
        deadline,
        repeats,
        agents: agents.map((agent) => agent.name),
        tasks,
      },
      null,
      2
    )
  );
  for (const task of tasks) {
    for (let i = 1; i <= repeats; i++) {
      for (const agent of agents) {
        const result = await run(task, agent, browser, i, deadline, out, handoff);
        results.push(result);
        await appendFile(join(out, 'results.jsonl'), `${JSON.stringify(result)}\n`);
        console.log(`${task.trip.id} · ${agent.name} ${i}/${repeats} · ${result.outcome}`);
      }
    }
  }
  await writeReport(out, results);
  console.log(`${results.length} simulated runs · ${join(out, 'report.html')}`);
  if (results.some((row) => row.outcome === 'harness_error')) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode ||= 1;
});
