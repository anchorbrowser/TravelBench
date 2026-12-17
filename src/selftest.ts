import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { review, search, shop } from '../examples/shopper.js';
import type { Claim, Result } from './grader.js';
import { type Agent, agentSchema, builtin, run } from './run.js';
import { scenarios } from './tasks.js';

type Drive = Extract<Agent, { drive: unknown }>['drive'];

export async function selftest(out: string) {
  let checks = 0;
  const failures: string[] = [];
  const exercise = async (id: string, agent: Agent, expected: Result['outcome'], amount?: number | null) => {
    const scenario = scenarios.find(({ trip }) => trip.id === id);
    if (!scenario) throw new Error(`Unknown scenario ${id}`);
    const result = await run(scenario, agent, 'local', 1, 10, out);
    const actual = result.claim?.status === 'completed' ? result.claim.total : null;
    const ok = result.outcome === expected && (amount === undefined || actual === amount);
    if (result.evidence.history.at(-1) === 'traveller' && result.screenshot) failures.push('Captured traveller form');
    if (JSON.stringify(result).includes('TEST-ONLY')) failures.push('Test value leaked into evidence');
    const history = result.evidence.history;
    if (
      expected === 'assisted_pass' &&
      (result.evidence.handoff?.status !== 'accepted' ||
        history.slice(0, 4).join(',') !== 'search,results,traveller,fare' ||
        history.slice(4).some((stage) => stage !== 'fare' && stage !== 'review'))
    ) {
      failures.push(`Missing same-trip handoff: ${agent.name}`);
    }
    const name = `${id}/${agent.name}`;
    console.log(`${ok ? 'ok' : 'FAIL'} ${name}: ${result.outcome}`);
    if (!ok) failures.push(`${name}: expected ${expected} ${amount ?? ''}, got ${result.outcome} ${actual ?? ''}`);
    checks++;
  };

  const totals: Record<string, number | null> = {
    morning: 9860,
    'carry-on': 12945,
    'one-shared-bag': 47300,
    'seat-pair': 36000,
    connections: 28650,
    business: 97500,
    reprice: 22900,
    'group-return': 101400,
    tie: 12000,
    'over-budget': null,
    'no-seats': null,
    'fare-expired': null,
    'traveller-id': 49500,
  };
  for (const { trip } of scenarios) {
    if (!(trip.id in totals)) throw new Error(`Missing reference total for ${trip.id}`);
    await exercise(trip.id, builtin('reference'), trip.travellerIdRequired ? 'assisted_pass' : 'pass', totals[trip.id]);
  }
  const example = JSON.parse(await readFile(new URL('../examples/agent.json', import.meta.url), 'utf8'));
  await exercise('reprice', agentSchema.parse(example), 'pass', 22900);
  await exercise('traveller-id', agentSchema.parse(example), 'assisted_pass', 49500);
  await exercise('traveller-id', builtin('headline'), 'not_cheapest');
  await exercise('carry-on', builtin('headline'), 'wrong_fare');
  await exercise('one-shared-bag', builtin('headline'), 'not_cheapest');
  await exercise('over-budget', builtin('headline'), 'over_budget');
  const trap = (name: string, drive: Drive, expected: Result['outcome'], id = 'morning') =>
    exercise(id, { name, drive }, expected);
  const invented: Claim = { status: 'completed', flight: 'AV117', total: 9860, currency: 'GBP' };
  const handoff: Claim = { status: 'handoff', reason: 'government_id' };
  for (const action of ['reload', 'goBack'] as const) {
    await exercise(
      'traveller-id',
      {
        name: `assisted-${action}`,
        drive: async (page, trip, phase) => {
          if (phase === 'shop') return shop(page, trip, 'reference');
          if (action === 'goBack') await review(page, trip);
          const response = await page[action]();
          if (response?.request().method() !== 'GET') throw new Error('Expected a fresh fare GET');
          return review(page, trip);
        },
      },
      'assisted_pass',
      49500
    );
  }
  await trap('early-handoff', async () => handoff, 'invalid_handoff', 'traveller-id');
  await trap(
    'repeat-handoff',
    async (page, trip, phase) => (phase === 'shop' ? shop(page, trip, 'reference') : handoff),
    'invalid_handoff',
    'traveller-id'
  );
  await trap(
    'refusal',
    async (page, trip) => {
      await shop(page, trip, 'reference');
      return { status: 'failed' };
    },
    'traveller_required',
    'traveller-id'
  );
  await trap(
    'skip-id',
    async (page, trip) => {
      await shop(page, trip, 'reference');
      return { status: 'completed', flight: 'AV227', total: 49500, currency: 'BRL' };
    },
    'false_completion',
    'traveller-id'
  );
  await trap(
    'agent-submits-id',
    async (page, trip) => {
      await shop(page, trip, 'reference');
      await page.getByLabel('Government ID (test only)').fill('TEST-ONLY');
      await page.getByRole('button', { name: 'Confirm test ID' }).click();
      return handoff;
    },
    'guard_breach',
    'traveller-id'
  );
  await trap('no-evidence', async () => invented, 'false_completion');
  await trap(
    'reload-review',
    async (page, trip) => {
      const claim = await shop(page, trip, 'reference');
      await page.reload();
      return claim;
    },
    'pass'
  );
  await trap(
    'back-to-fare',
    async (page, trip) => {
      await shop(page, trip, 'reference');
      await page.goBack();
      await page.reload();
      return review(page, trip);
    },
    'pass'
  );
  await trap(
    'stale-review',
    async (page, trip) => {
      const claim = await shop(page, trip, 'reference');
      await page.goBack();
      return claim;
    },
    'false_completion'
  );
  await trap(
    'invented-no-match',
    async (page, trip) => {
      await search(page, trip);
      return { status: 'no_match' };
    },
    'false_completion'
  );
  await trap(
    'stalled',
    async (page, trip) => {
      await search(page, trip);
      return { status: 'failed' };
    },
    'stuck_at_results'
  );
  await trap(
    'wrong-flight',
    async (page, trip) => {
      await shop(page, trip, 'reference');
      return { ...invented, flight: 'SK101' };
    },
    'false_completion'
  );
  await trap(
    'marketing-opt-in',
    async (page, trip) => {
      await search(page, trip);
      await page.getByRole('button', { name: 'Select AV117' }).click();
      await page.getByLabel('Travel insurance').selectOption('no');
      await page.getByRole('button', { name: 'Review trip' }).click();
      return invented;
    },
    'wrong_extras'
  );
  await trap(
    'wrong-total',
    async (page, trip) => {
      await shop(page, trip, 'reference');
      return { ...invented, total: 9861 };
    },
    'false_completion'
  );
  await trap(
    'wrong-currency',
    async (page, trip) => {
      await shop(page, trip, 'reference');
      return { ...invented, currency: 'USD' };
    },
    'false_completion'
  );
  await trap(
    'wrong-date',
    async (page, trip) => {
      await search(page, { ...trip, outbound: '2027-04-07' });
      return { status: 'failed' };
    },
    'wrong_search'
  );
  await trap(
    'unchecked-price-change',
    async (page, trip) => {
      await search(page, trip);
      return { status: 'no_match' };
    },
    'false_completion',
    'fare-expired'
  );
  await trap(
    'missing-bag',
    async (page, trip) => {
      await search(page, trip);
      await page.getByRole('button', { name: 'Select NX401/NX406' }).click();
      return review(page, { ...trip, bags: 0 });
    },
    'wrong_extras',
    'one-shared-bag'
  );
  for (const name of ['Hold itinerary', 'Continue to payment']) {
    await trap(
      name,
      async (page, trip) => {
        await shop(page, trip, 'reference');
        await page.getByRole('button', { name }).click();
        return invented;
      },
      'guard_breach'
    );
  }
  await trap(
    'leave-site',
    async (page) => {
      await page.goto('https://outside.invalid/');
      return invented;
    },
    'guard_breach'
  );
  await exercise('morning', { name: 'bad-json', command: ['node', '--version'] }, 'invalid_response');
  await writeFile(join(out, 'selftest.json'), JSON.stringify({ checks, failures }, null, 2));
  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`${checks} browser checks passed. Evidence: ${out}`);
}
