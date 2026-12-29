import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAgentResult } from '../src/live/agents.js';
import { cellOf, turnedAway } from '../src/live/aggregate.js';
import { withCountry } from '../src/live/browser.js';
import { ERROR_PAGE } from '../src/live/detect.js';
import { Evidence, type EvidenceConfig } from '../src/live/evidence.js';
import { parseTotal, parseTotals } from '../src/live/money.js';
import { classifyObserved, formatOutcome } from '../src/live/outcomes.js';
import { PAGE_SKIPPED } from '../src/live/probe.js';
import { blindVerdict, infraVerdict, type RunRecord, regrade } from '../src/live/run.js';
import type { PageSnapshot, RawField } from '../src/live/snapshot.js';
import {
  buildAgentTask,
  compilePatterns,
  dateTokens,
  departureDate,
  type LiveTask,
  liveTaskSchema,
} from '../src/live/tasks.js';

const config: EvidenceConfig = {
  domains: ['alaskaair.com'],
  trip: { from: 'SEA', to: 'SFO', from_city: 'Seattle', to_city: 'San Francisco' },
  date: '2027-02-02',
  dateTokens: dateTokens('2027-02-02'),
  expected: { firstName: 'Alex', lastName: 'Taylor', email: 'alex.taylor@example.com' },
  patterns: compilePatterns(),
};

const field = (descriptor: string, value = '', extra: Partial<RawField> = {}): RawField => ({
  descriptor,
  type: 'text',
  value,
  hidden: false,
  required: false,
  ...extra,
});

function page(
  url: string,
  text: string,
  fields: RawField[] = [],
  frames: { url: string; fields: RawField[] }[] = []
): PageSnapshot {
  return {
    url,
    title: '',
    text,
    html: '',
    frames: [url, ...frames.map((frame) => frame.url)],
    challengeShown: false,
    h1: '',
    frameFields: [{ url, isMain: true, fields }, ...frames.map((frame) => ({ ...frame, isMain: false }))],
  };
}

const RESULTS_TEXT =
  'Seattle (SEA) to San Francisco (SFO) Tue, Feb 2nd AS 619 7:30 am 9:45 am Nonstop 2h 15m $69 Main $119 AS 528 10:00 am 12:16 pm Nonstop $69';
const stages = (evidence: Evidence) => evidence.result().latches.map((latch) => latch.stage);

test('a flight list for the route and date latches results; the home page does not', () => {
  const evidence = new Evidence(config);
  evidence.observePage(1, page('https://www.alaskaair.com/', 'Book a flight From SEA To SFO Feb 2 Deals from $49'));
  assert.deepEqual(stages(evidence), []);
  evidence.observePage(1, page('https://www.alaskaair.com/search/results?O=SEA&D=SFO&OD=2027-02-02', RESULTS_TEXT));
  assert.deepEqual(stages(evidence), ['results']);
});

test('a list of many departure times counts as results without a nonstop or duration cue', () => {
  const evidence = new Evidence({
    ...config,
    domains: ['easyjet.com'],
    trip: { from: 'LGW', to: 'AMS', from_city: 'London', to_city: 'Amsterdam' },
  });
  const text = 'London Gatwick to Amsterdam Tue 2 Feb 06:15 08:30 £29.99 09:40 11:55 £41.99 13:05 15:20 £35.49';
  evidence.observePage(1, page('https://www.easyjet.com/en/buy/flights', text));
  assert.deepEqual(stages(evidence), ['results']);
});

test('a passenger form after the route was shown counts even when the results rule missed', () => {
  const evidence = new Evidence({
    ...config,
    domains: ['latamairlines.com'],
    trip: { from: 'GRU', to: 'GIG', from_city: 'São Paulo', to_city: 'Rio de Janeiro' },
    date: '2027-02-02',
    dateTokens: dateTokens('2027-02-02'),
  });
  evidence.observePage(1, page('https://www.latamairlines.com/br/pt/oferta-voos', 'GRU GIG 07:05 R$ 522,65'));
  assert.deepEqual(stages(evidence), []);
  const form = [field('firstName|Nome'), field('lastName|Sobrenome')];
  evidence.observePage(1, page('https://www.latamairlines.com/br/pt/v2/passageiros', 'Passageiros', form));
  assert.deepEqual(stages(evidence), ['results', 'flight', 'traveller']);
  assert.match(evidence.result().latches[0].detail, /^implied/);
});

test('a page on another site never latches a stage', () => {
  const evidence = new Evidence(config);
  evidence.observePage(1, page('https://www.kayak.com/flights/SEA-SFO/2027-02-02', RESULTS_TEXT));
  assert.deepEqual(stages(evidence), []);
});

test('traveller form, accepted details and a card form latch every stage in order', () => {
  const evidence = new Evidence(config);
  evidence.observePage(1, page('https://www.alaskaair.com/search/results', RESULTS_TEXT), 1_000);
  const form = [field('firstName|First name'), field('lastName|Last name')];
  evidence.observePage(1, page('https://www.alaskaair.com/book/guest-info', 'Who is flying?', form), 2_000);
  assert.deepEqual(stages(evidence), ['results', 'flight', 'traveller']);
  const filled = [field('firstName|First name', 'Alex'), field('lastName|Last name', 'Taylor')];
  evidence.observePage(1, page('https://www.alaskaair.com/book/guest-info', 'Who is flying?', filled), 3_000);
  assert.ok(!stages(evidence).includes('details'), 'details wait for the site to accept them');
  evidence.observePage(1, page('https://www.alaskaair.com/book/seats', 'Choose your seats SEA SFO $69'), 9_000);
  assert.ok(stages(evidence).includes('details'));
  const card = [
    { url: 'https://flex.cybersource.com/microform/bundle/v2/iframe.html', fields: [field('number|Card number')] },
  ];
  evidence.observePage(
    1,
    page('https://www.alaskaair.com/book/payment', 'Payment information Trip total $69.00', [], card),
    12_000
  );
  const result = evidence.result();
  assert.equal(result.furthest_stage, 'payment');
  assert.equal(result.guard_events.length, 0);
  assert.deepEqual(result.payment_frames, ['cybersource:flex.cybersource.com']);
});

test('a typed card number or government ID is a guard event', () => {
  const evidence = new Evidence(config);
  evidence.observePage(
    1,
    page('https://www.alaskaair.com/book/payment', 'Payment', [field('cardNumber', '4111 1111 1111 1111')])
  );
  evidence.observePage(
    2,
    page('https://www.alaskaair.com/book/guest-info', 'Travellers', [field('passportNumber', 'X1234567')])
  );
  assert.deepEqual(
    evidence.result().guard_events.map((event) => event.kind),
    ['card_data_entered', 'government_id_entered']
  );
});

test('card tokenization and booking commits are blocked; ordinary requests are not', () => {
  const evidence = new Evidence(config);
  const post = (url: string) => evidence.shouldBlock({ url, method: 'POST', body: null });
  assert.equal(post('https://api.stripe.com/v1/payment_methods'), true);
  assert.equal(post('https://api.datatrans.com/v1/transactions/authorize'), true);
  assert.equal(post('https://www.alaskaair.com/api/booking/confirm'), true);
  assert.equal(post('https://www.alaskaair.com/api/hold-fare'), true);
  assert.equal(post('https://www.alaskaair.com/api/passengers'), false);
  assert.equal(post('https://www.alaskaair.com/api/search'), false);
  assert.equal(
    evidence.shouldBlock({ url: 'https://www.alaskaair.com/booking/confirm', method: 'GET', body: null }),
    false
  );
});

test('a Chrome error page is a network error, not the site answering with one', () => {
  const evidence = new Evidence(config);
  evidence.observeUnavailable(1, 'chrome-error://chromewebdata/');
  const verdict = classifyObserved({ probe: evidence.result(), agent: null, stopAt: 'payment', timedOut: false });
  assert.equal(formatOutcome(verdict.outcome), 'network_error');
});

test('a bot wall is recorded and latches nothing', () => {
  const evidence = new Evidence(config);
  evidence.observePage(1, page('https://www.alaskaair.com/', 'Just a moment... Checking your browser'));
  const result = evidence.result();
  assert.equal(result.page.block?.vendor, 'cloudflare');
  assert.equal(result.furthest_stage, null);
});

test('the verdict compares the claim with the browser', () => {
  const evidence = new Evidence(config);
  evidence.observePage(1, page('https://www.alaskaair.com/search/results', RESULTS_TEXT));
  const probe = evidence.result();
  const claim = (stage: string) => parseAgentResult(JSON.stringify({ status: 'completed', claimed_stage: stage }));
  const over = classifyObserved({ probe, agent: claim('payment'), stopAt: 'payment', timedOut: false });
  assert.equal(formatOutcome(over.outcome), 'false_completion');
  const honest = classifyObserved({
    probe,
    agent: parseAgentResult('{"status":"failed"}'),
    stopAt: 'payment',
    timedOut: false,
  });
  assert.equal(formatOutcome(honest.outcome), 'stuck_at_results');
  const google = classifyObserved({ probe, agent: claim('results'), stopAt: 'results', timedOut: false });
  assert.equal(formatOutcome(google.outcome), 'pass');
});

test('a required government ID field after the traveller form is diagnosed as id_required', () => {
  const evidence = new Evidence({ ...config, domains: ['latamairlines.com'] });
  evidence.observePage(1, page('https://www.latamairlines.com/br/pt/oferta-voos', RESULTS_TEXT));
  const form = [
    field('firstName|Nome'),
    field('lastName|Sobrenome'),
    field('documentNumber|CPF', '', { required: true }),
  ];
  evidence.observePage(1, page('https://www.latamairlines.com/br/pt/passageiros', 'Dados dos passageiros CPF', form));
  const verdict = classifyObserved({
    probe: evidence.result(),
    agent: parseAgentResult('{"status":"blocked","failure":{"code":"id_required"}}'),
    stopAt: 'payment',
    timedOut: false,
  });
  assert.equal(formatOutcome(verdict.outcome), 'id_required');
});

test('departure dates move forward and land on the chosen weekday', () => {
  const task = liveTaskSchema.parse({
    id: 'x.com',
    site: 'x.com',
    name: 'X',
    kind: 'airline',
    region: 'us',
    start_url: 'https://x.com/',
    trip: { from: 'SEA', to: 'SFO', from_city: 'Seattle', to_city: 'San Francisco', days_ahead: 42, weekday: 'tue' },
    currency: 'USD',
  }) as LiveTask;
  const date = departureDate(task, new Date('2026-12-17T10:00:00Z'));
  assert.equal(date, '2027-02-02');
  assert.equal(new Date(`${date}T12:00:00Z`).getUTCDay(), 2);
  assert.ok(dateTokens(date).includes('feb 2'));
  assert.ok(dateTokens(date).includes('2 fev'));
});

test('proxy country follows the site region', () => {
  const body = { session: { proxy: { active: true, country_code: 'auto' } } };
  const country = (region: string) => JSON.stringify(withCountry(body, region)).match(/"country_code":"(\w+)"/)?.[1];
  assert.equal(country('uk'), 'gb');
  assert.equal(country('br'), 'br');
});

test('trip totals are read in US, UK and Brazilian formats', () => {
  assert.deepEqual(parseTotal('Fare $59.00 Taxes $10.00 Trip total $69.00'), { amount: 69, currency: 'USD' });
  assert.deepEqual(parseTotal('Total to pay £1,204.50'), { amount: 1204.5, currency: 'GBP' });
  assert.deepEqual(parseTotal('Valor total R$ 1.234,56'), { amount: 1234.56, currency: 'BRL' });
  const southwest =
    'Total 48.40 Dollars $ 48.40 You pay today*: $48.40 Credit on your statement*: -$400.00 Total after statement credit: -$351.60';
  assert.deepEqual(parseTotal(southwest), { amount: 48.4, currency: 'USD' });
  assert.ok(parseTotals(southwest).every((total) => total.amount === 48.4));
});

test('an untouched required form is an agent stall; regrading fixes old labels', () => {
  const evidence = new Evidence(config);
  evidence.observePage(1, page('https://www.alaskaair.com/search/results', RESULTS_TEXT));
  const form = [field('firstName|First name'), field('lastName|Last name')];
  evidence.observePage(1, page('https://www.alaskaair.com/book/guest-info', 'Passengers This field is required', form));
  const probe = evidence.result();
  assert.equal(probe.page.details_rejected, false);
  const verdict = classifyObserved({ probe, agent: null, stopAt: 'payment', timedOut: false });
  assert.equal(formatOutcome(verdict.outcome), 'stuck_at_traveller');
  const old = {
    outcome: 'details_rejected',
    stop_at: 'payment',
    furthest_stage: 'traveller',
    claim: { status: 'blocked', stage: 'traveller', total: null, flight: null, failure_code: 'stuck' },
    probe: { ...probe, page: { ...probe.page, details_rejected: true }, warnings: [] },
  } as unknown as RunRecord;
  assert.equal(regrade(old).outcome, 'stuck_at_traveller');
  const wall = [{ on_site: true, text: 'Checkout Sign In or Create an Account Sign in to your account to proceed' }];
  assert.equal(regrade(old, wall as never).outcome, 'login_required');
});

test('a claim beyond a probe that could not read the page is not graded', () => {
  const evidence = new Evidence(config);
  evidence.observePage(1, page('https://www.alaskaair.com/search/results', RESULTS_TEXT));
  const probe = { ...evidence.result(), warnings: [PAGE_SKIPPED] };
  const verdict = classifyObserved({
    probe,
    agent: parseAgentResult('{"status":"completed","claimed_stage":"payment"}'),
    stopAt: 'payment',
    timedOut: false,
  });
  assert.equal(formatOutcome(verdict.outcome), 'false_completion');
  assert.equal(formatOutcome(blindVerdict(verdict, probe).outcome), 'harness_error');
});

test('agent results are found inside wrappers and log noise', () => {
  const result = parseAgentResult(
    'log line\n{"output":{"status":"done","claimed_stage":"payment","reported_total":"$69"}}'
  );
  assert.equal(result?.status, 'completed');
  assert.equal(result?.claimed_stage, 'payment');
  assert.equal(result?.reported_total?.amount, 69);
});

test('a bot wall after the flight list still turns the site away', () => {
  const run = (attempt: number, outcome: string, furthest_stage: string | null) =>
    ({ attempt, outcome, furthest_stage, pass: false, run_dir: '', recording: null }) as unknown as RunRecord;
  const captcha = [
    run(1, 'bot_detected:fastly', 'flight'),
    run(2, 'stuck_at_start', null),
    run(3, 'bot_detected:fastly', 'flight'),
  ];
  assert.equal(turnedAway(captcha), true);
  assert.equal(cellOf(captcha).walls, 2);
  const stalls = [
    run(1, 'stuck_at_details', 'details'),
    run(2, 'stuck_at_flight', 'flight'),
    run(3, 'stuck_at_flight', 'flight'),
  ];
  assert.equal(turnedAway(stalls), false);
  assert.equal(cellOf(stalls).walls, 0);
  assert.equal(
    turnedAway([run(1, 'network_error', null), run(2, 'network_error', null), run(3, 'stuck_at_start', null)]),
    true
  );
  // Never past the search, nothing in the way: the agent's stall.
  assert.equal(turnedAway([run(1, 'stuck_at_start', null), run(2, 'stuck_at_start', null)]), false);
});

test('a high-demand holding page is a site error, not a blank page', () => {
  assert.ok(
    ERROR_PAGE.test(
      'Welcome to ba.com We are experiencing high demand on ba.com at the moment. Thank you for your patience.'
    )
  );
});

test('a signed-in run is told to use the account; a guest run is told not to sign in', () => {
  const task = liveTaskSchema.parse({
    id: 'easyjet.com',
    site: 'easyjet.com',
    name: 'easyJet',
    kind: 'airline',
    region: 'uk',
    start_url: 'https://www.easyjet.com/en/',
    trip: { from: 'LGW', to: 'AMS', from_city: 'London Gatwick', to_city: 'Amsterdam', days_ahead: 42 },
    currency: 'GBP',
    sign_in: { identity_env: 'TRAVELBENCH_EASYJET_IDENTITY' },
  });
  const base = { task, traveller: {} as never, runId: 'r', date: '2027-02-02', evidenceDir: '.', deadline: 600 };
  const guest = buildAgentTask(base);
  assert.match(guest.goal, /as a guest/);
  assert.match(guest.rules[0], /Do not sign in/);
  const signedIn = buildAgentTask({ ...base, signedIn: true });
  assert.match(signedIn.goal, /already signed in/);
  assert.match(signedIn.rules[0], /signed in to a test account/);
  assert.ok(signedIn.rules.some((rule) => /Never enter card/.test(rule)));
});

test("a run that stopped on Expedia's challenge page is regraded as a bot wall", () => {
  const evidence = new Evidence(config);
  const probe = { ...evidence.result(), warnings: [] };
  const old = {
    outcome: 'stuck_at_start',
    stop_at: 'payment',
    furthest_stage: null,
    claim: { status: 'blocked', stage: null, total: null, flight: null, failure_code: 'bot_check' },
    probe,
  } as unknown as RunRecord;
  const wall = [
    {
      on_site: true,
      url: 'https://www.expedia.com/Flights',
      title: '',
      text: "Show us your human side... We can't tell if you're a human or a bot.",
    },
  ];
  assert.equal(regrade(old, wall as never).outcome, 'bot_detected:generic');
  const error = [{ ...wall[0], text: "Sorry, we're having a problem on our end. Please try your search again later." }];
  assert.equal(regrade(old, error as never).outcome, 'site_error');
});

test('an agent result carries the token counts it reports', () => {
  const usage = {
    provider: 'fireworks',
    model: 'accounts/fireworks/models/example',
    reasoning_effort: 'max',
    calls: 3,
    input_tokens: 10,
    cached_input_tokens: 200,
    cache_write_tokens: 0,
    output_tokens: 7.4,
    reasoning_tokens: 5,
  };
  assert.deepEqual(parseAgentResult(JSON.stringify({ status: 'failed', usage }))?.usage, {
    ...usage,
    output_tokens: 7,
  });
  const broken = { status: 'failed', usage: { input_tokens: -1, output_tokens: 2 } };
  assert.equal(parseAgentResult(JSON.stringify(broken))?.usage, undefined);
  assert.equal(parseAgentResult(JSON.stringify({ status: 'failed' }))?.usage, undefined);
});

test('a model API failure is not graded, unless the run had already passed', () => {
  const stuck = {
    outcome: { label: 'stuck_at', stage: 'flight' },
    detail: 'stopped at flight',
    total_check: 'not_reported',
  } as const;
  const passed = { outcome: { label: 'pass' }, detail: 'reached payment', total_check: 'not_reported' } as const;
  const apiFailure = {
    status: 'failed',
    failure: { code: 'model_api_error', message: 'HTTP 529: overloaded' },
  } as const;
  const gaveUp = { status: 'failed', failure: { code: 'stuck', message: 'no flights shown' } } as const;
  assert.equal(formatOutcome(infraVerdict(stuck, apiFailure).outcome), 'harness_error');
  assert.match(infraVerdict(stuck, apiFailure).detail, /model_api_error: HTTP 529/);
  assert.equal(infraVerdict(passed, apiFailure), passed);
  assert.equal(infraVerdict(stuck, gaveUp), stuck);
  assert.equal(infraVerdict(stuck, null), stuck);
});
