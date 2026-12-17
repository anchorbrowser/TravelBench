import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { goal, type Result } from './grader.js';
import { liveRoutes, runLive } from './live.js';
import { probe, sites } from './probe.js';
import { writeReport } from './report.js';
import { type Agent, agentSchema, builtin, errorMessage, run } from './run.js';
import { selftest } from './selftest.js';
import { scenarios } from './tasks.js';

const usage = `pnpm bench <command>
  live           --site DOMAIN|all --date YYYY-MM-DD [--runs 1] [--browser local|cdp] [--channel chrome]
                 ${liveRoutes.map((route) => route.site).join(', ')} (real flight searches; no checkout)
  validate       List validated simulations and live routes
  selftest       Run local browser checks, including the command adapter
  run            [--agent reference|headline|config.json]... [--task ID] [--runs 3] [--deadline 120]
                 [--handoff simulated|live-view] (live-view requires --browser cdp)
  probe          --site DOMAIN  (one live entry page only, no agent or form interaction)

run, live and probe: --browser local|cdp (set FLIGHT_BENCH_CDP_URL for cdp)
All except validate: --out NEW_DIRECTORY`;

async function loadAgent(value: string): Promise<Agent> {
  if (value === 'reference' || value === 'headline') return builtin(value);
  const config = agentSchema.parse(JSON.parse(await readFile(value, 'utf8')));
  if (['reference', 'headline'].includes(config.name)) throw new Error(`Reserved agent name: ${config.name}`);
  return config;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      agent: { type: 'string', multiple: true },
      task: { type: 'string' },
      date: { type: 'string' },
      runs: { type: 'string' },
      deadline: { type: 'string' },
      handoff: { type: 'string' },
      browser: { type: 'string' },
      channel: { type: 'string' },
      site: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const [command] = positionals;
  if (values.help || !command) return console.log(usage);
  if (positionals.length !== 1 || !['validate', 'run', 'selftest', 'probe', 'live'].includes(command))
    throw new Error(usage);
  const allowed = {
    validate: [],
    selftest: ['out'],
    probe: ['site', 'out', 'browser'],
    live: ['site', 'date', 'out', 'browser', 'channel', 'runs'],
    run: ['out', 'browser', 'agent', 'task', 'runs', 'deadline', 'handoff'],
  } as Record<string, string[]>;
  for (const key of Object.keys(values)) {
    if (!allowed[command].includes(key)) throw new Error(`Unexpected --${key} for ${command}`);
  }
  if (command === 'validate') {
    for (const { trip } of scenarios) console.log(`${trip.id}: ${goal(trip)}`);
    console.log(`${scenarios.length} simulations validated. Entry probes: ${[...sites.keys()].join(', ')}`);
    for (const task of liveRoutes) console.log(`Live: ${task.site} · ${task.from} → ${task.to}`);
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
  const agents = await Promise.all((values.agent ?? ['reference']).map(loadAgent));
  if (new Set(agents.map((agent) => agent.name)).size !== agents.length) throw new Error('Duplicate agent name');
  const repeats = Number(values.runs ?? (command === 'live' ? 1 : 3));
  const deadline = Number(values.deadline ?? 120);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 100) throw new Error('Expected --runs 1–100');
  if (!Number.isInteger(deadline) || deadline < 1 || deadline > 3600)
    throw new Error('Expected --deadline 1–3600 seconds');
  const site = sites.get(values.site ?? '');
  if (command === 'probe' && !site) throw new Error('Choose one --site from pnpm bench validate');

  const out = resolve(values.out ?? join(import.meta.dirname, '..', 'results', `${command}-${Date.now()}`));
  if (command === 'live') return runLive(values.site ?? '', values.date ?? '', browser, repeats, out, values.channel);
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out);
  if (command === 'selftest') return selftest(out);
  if (site) return probe(site, browser, out);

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
