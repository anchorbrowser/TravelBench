import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { claimSchema, extrasSchema, fareIssue, grade, lowestFare, type Result, stages } from '../src/grader.js';
import { writeReport } from '../src/report.js';
import { scenarios, tripSchema } from '../src/tasks.js';
import { writeLiveSite } from './live.js';

const root = join(import.meta.dirname, '..');
const source = join(root, 'published');
const dist = join(root, 'dist');
const out = join(dist, 'simulation');
const agents = ['reference', 'headline'] as const;
const manifest = z
  .strictObject({
    track: z.literal('simulation'),
    browser: z.literal('local'),
    handoff: z.literal('simulated'),
    startedAt: z.iso.datetime(),
    agents: z.tuple([z.literal('reference'), z.literal('headline')]),
    repeats: z.literal(3),
    deadline: z.int().positive(),
    tasks: z.array(z.unknown()),
  })
  .parse(JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')));
assert.deepEqual(manifest.tasks, scenarios, 'Published inventory differs from the task catalogue');

const flight = z.string().regex(/^[A-Z]{2}\d{3}(\/[A-Z]{2}\d{3})?$/);
const row = z.strictObject({
  runId: z.uuid(),
  agent: z.enum(agents),
  browser: z.literal('local'),
  browserVersion: z.string().regex(/^\d+(\.\d+)+$/),
  trip: tripSchema,
  attempt: z.int().min(1).max(manifest.repeats),
  durationMs: z.int().nonnegative(),
  claim: claimSchema,
  evidence: z.strictObject({
    history: z.array(z.enum(stages)).nonempty(),
    repriced: z.array(flight),
    wrongSearch: z.literal(false),
    handoff: z.strictObject({ mode: z.literal('simulated'), status: z.literal('accepted') }).optional(),
    review: extrasSchema.extend({ flight, total: z.int().nonnegative() }).optional(),
  }),
  outcome: z.enum(['pass', 'assisted_pass', 'wrong_fare', 'not_cheapest', 'over_budget', 'wrong_extras']),
  lowest: z.int().nonnegative().nullable(),
  fareIssue: z.string().optional(),
  screenshot: z.literal(true),
});

const runs: Result[] = (await readFile(join(source, 'results.jsonl'), 'utf8'))
  .trim()
  .split('\n')
  .map((line) => row.parse(JSON.parse(line)));
assert.equal(runs.length, scenarios.length * agents.length * manifest.repeats, 'Incomplete baseline');
const attempts = new Set<string>();
const ids = new Set<string>();
for (const run of runs) {
  const scenario = scenarios.find(({ trip }) => trip.id === run.trip.id);
  assert.ok(scenario, 'Unknown trip');
  assert.deepEqual(run.trip, scenario.trip);
  assert.equal(run.outcome, grade(scenario, run.evidence, run.claim), 'Unexpected verdict');
  assert.equal(run.lowest, lowestFare(scenario));
  const offer = scenario.offers.find((item) => item.flight === run.evidence.review?.flight);
  assert.equal(run.fareIssue, offer ? (fareIssue(run.trip, offer) ?? undefined) : undefined);
  attempts.add(`${run.agent}/${run.trip.id}/${run.attempt}`);
  ids.add(run.runId);
}
assert.equal(attempts.size, runs.length, 'Duplicate attempt');
assert.equal(ids.size, runs.length, 'Duplicate run ID');

// Never copy the working tree or a local results directory into the public build.
await rm(dist, { recursive: true, force: true });
// Where ffprobe is installed this also keeps the recording lengths, for the public build that has no ffprobe.
const live = writeLiveSite(dist, { keepLengths: true });
for (const run of runs) {
  const path = join('runs', run.runId);
  const png = await readFile(join(source, path, 'final.png'));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Invalid screenshot');
  await mkdir(join(out, path), { recursive: true });
  await writeFile(join(out, path, 'final.png'), png);
  await writeFile(join(out, path, 'run.json'), JSON.stringify(run, null, 2));
}
await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
await writeFile(join(out, 'results.jsonl'), `${runs.map((run) => JSON.stringify(run)).join('\n')}\n`);
await writeReport(out, runs, manifest.startedAt);
console.log(
  `TravelBench: live results ${JSON.stringify(live)} → dist/index.html · ${runs.length} simulation runs → dist/simulation/index.html`
);
