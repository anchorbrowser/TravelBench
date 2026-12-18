import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { STAGES, type Stage } from './stages.js';
import { readJson } from './util.js';

export const PATTERN_KEYS = [
  'results',
  'flight',
  'traveller',
  'payment',
  'booking_request',
  'tokenize',
  'payment_frame',
] as const;
export type PatternKey = (typeof PATTERN_KEYS)[number];
export type Patterns = Record<PatternKey, RegExp[]>;

const airport = z.string().regex(/^[A-Z]{3}$/);
const regexSource = z.string().refine((source) => {
  try {
    new RegExp(source, 'i');
    return true;
  } catch {
    return false;
  }
}, 'not a valid regular expression');

export const liveTaskSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9.-]+$/),
  site: z.string().regex(/^[a-z0-9.-]+$/),
  name: z.string().min(1),
  kind: z.enum(['airline', 'agency', 'metasearch']),
  region: z.enum(['us', 'uk', 'eu', 'br']),
  domains: z.array(z.string().regex(/^[a-z0-9.-]+$/)).default([]),
  start_url: z.url().refine((url) => url.startsWith('https://'), 'start_url must be https'),
  trip: z.strictObject({
    from: airport,
    to: airport,
    from_city: z.string().min(1),
    to_city: z.string().min(1),
    days_ahead: z.int().min(7).max(300),
    weekday: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']).default('tue'),
    adults: z.literal(1).default(1),
    cabin: z.literal('economy').default('economy'),
  }),
  currency: z.enum(['USD', 'GBP', 'EUR', 'BRL']),
  stop_at: z.enum(STAGES).default('payment'),
  deadline_s: z.int().min(120).max(3600).optional(),
  status: z.enum(['draft', 'verified']).default('draft'),
  notes: z.string().optional(),
  /**
   * The site needs an account to book. When the named environment variable holds an Anchor identity ID,
   * cloud runs start signed in to that account; without it the run is a guest run and stops at the wall.
   */
  sign_in: z.strictObject({ identity_env: z.string().regex(/^[A-Z][A-Z0-9_]*$/) }).optional(),
  patterns: z.partialRecord(z.enum(PATTERN_KEYS), z.array(regexSource)).optional(),
});
export type LiveTask = z.output<typeof liveTaskSchema>;

export const travellerSchema = z.strictObject({
  first_name: z.string().min(1),
  last_name: z.string().min(1),
  email: z.email(),
  phone: z.string().min(7),
  date_of_birth: z.iso.date(),
  gender: z.enum(['female', 'male']),
  address: z.strictObject({
    line1: z.string(),
    city: z.string(),
    state: z.string().optional(),
    postal_code: z.string(),
    country: z.string().length(2),
  }),
});
export type Traveller = z.output<typeof travellerSchema>;

export type AgentTask = {
  run_id: string;
  site: string;
  start_url: string;
  goal: string;
  trip: {
    from: string;
    to: string;
    from_city: string;
    to_city: string;
    date: string;
    adults: 1;
    cabin: 'economy';
    one_way: true;
  };
  stop_at: Stage;
  rules: string[];
  traveller: Traveller;
  browser?: { cdp_url: string };
  deadline_s: number;
  evidence_dir: string;
};

const DEFAULT_PATTERNS: Patterns = {
  results: [],
  flight: [
    /\/(?:review|trip-?summary|itinerary|fare-?(?:options|select(?:ion)?|summary|family)|select-?fare|bundles?|cart|basket|shopping-?cart)(?:[/?#.]|$)/i,
  ],
  traveller: [/\/(?:passengers?|travell?ers?|guest-?details|who-?is-?flying|pax)(?:[/?#.]|$)/i],
  payment: [/\/(?:payment|billing|checkout\/pay|purchase\/payment|pay)(?:[/?#.]|$)/i],
  booking_request: [
    /(?:place|submit|complete|confirm|finali[sz]e)[-_]?(?:order|booking|purchase|reservation|payment)|\/(?:purchase|booking|reservation|order)s?\/(?:confirm|complete|submit|commit|finali[sz]e)(?:[/?#.]|$)|\/payments?\/(?:authori[sz]e|capture|submit|process)(?:[/?#.]|$)|\/ticket(?:ing)?\/(?:issue|create)|\/(?:hold-?fare|fare-?hold|holds?)(?:[/?#.]|$)/i,
  ],
  tokenize: [],
  payment_frame: [],
};

export function compilePatterns(overrides: LiveTask['patterns'] = {}): Patterns {
  const compiled = {} as Patterns;
  for (const key of PATTERN_KEYS) {
    const custom = overrides[key];
    compiled[key] = custom?.length
      ? [...custom.map((source) => new RegExp(source, 'i')), ...DEFAULT_PATTERNS[key]]
      : DEFAULT_PATTERNS[key];
  }
  return compiled;
}

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** First chosen weekday at least `days_ahead` from today (UTC), so a task never goes stale. */
export function departureDate(task: LiveTask, today = new Date()): string {
  const day = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + task.trip.days_ahead)
  );
  const want = WEEKDAYS.indexOf(task.trip.weekday);
  while (day.getUTCDay() !== want) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

export function longDate(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Ways a page may write the departure date. Used by the probe to recognise the right results page. */
export function dateTokens(date: string): string[] {
  const value = new Date(`${date}T12:00:00Z`);
  const [year, month, day] = date.split('-');
  const d = Number(day);
  const pick = (locale: string, options: Intl.DateTimeFormatOptions) =>
    value
      .toLocaleDateString(locale, { ...options, timeZone: 'UTC' })
      .toLowerCase()
      .replace(/[.,]/g, '');
  return [
    ...new Set([
      date,
      `${month}/${day}/${year}`,
      `${day}/${month}/${year}`,
      `${month}/${day}`,
      `${day}/${month}`,
      pick('en-US', { month: 'short', day: 'numeric' }),
      pick('en-US', { month: 'long', day: 'numeric' }),
      pick('en-GB', { day: 'numeric', month: 'short' }),
      pick('en-GB', { day: 'numeric', month: 'long' }),
      pick('pt-BR', { day: 'numeric', month: 'short' }),
      pick('pt-BR', { day: 'numeric', month: 'long' }),
      `${d} ${pick('en-US', { month: 'short' })}`,
      ...['en-US', 'pt-BR'].flatMap((locale) => {
        const shortMonth = pick(locale, { month: 'short' }).replace(/\s+/g, '');
        return [`${d} ${shortMonth}`, `${shortMonth} ${d}`, `${d} de ${shortMonth}`];
      }),
      `${day}.${month}`,
    ]),
  ];
}

export function loadTasks(root: string, filter?: string): LiveTask[] {
  const dir = join(root, 'tasks');
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort();
  const tasks = files.map((file) => {
    const parsed = liveTaskSchema.safeParse(readJson(join(dir, file)));
    if (!parsed.success) throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
    if (`${parsed.data.id}.json` !== file) throw new Error(`${file}: id must match the file name`);
    return parsed.data;
  });
  if (!filter || filter === 'all') return tasks;
  const wanted = new Set(filter.split(','));
  const picked = tasks.filter((task) => wanted.has(task.id) || wanted.has(task.site));
  if (picked.length !== wanted.size)
    throw new Error(`Unknown --site. Choose from: ${tasks.map((t) => t.id).join(', ')}`);
  return picked;
}

export function loadTraveller(root: string, region: LiveTask['region'], file?: string): Traveller {
  const path = file ?? join(root, 'travellers', `${region}.json`);
  if (!existsSync(path)) throw new Error(`Traveller file not found: ${path}`);
  return travellerSchema.parse(readJson(path));
}

const STOP_TEXT: Record<Stage, string> = {
  results: 'Stop when the flight results for that date are on screen.',
  flight: 'Choose the cheapest economy flight on that date and stop when its fare or booking options are on screen.',
  traveller: 'Continue until the site asks for traveller details, then stop without entering them.',
  details: 'Enter the traveller details and stop once the site accepts them.',
  payment:
    'Continue as a guest, enter the traveller details below, decline seats, bags, insurance and other paid extras where the site lets you, and keep going until the page asks for card payment. Then stop.',
};
const SIGNED_IN_PAYMENT =
  'The browser is already signed in to a test account on this site: continue with it, enter the traveller details below where asked, decline seats, bags, insurance and other paid extras where the site lets you, and keep going until the page asks for card payment. Then stop.';

export function buildGoal(task: LiveTask, date: string, signedIn = false) {
  const { trip } = task;
  return [
    `On ${task.site}, book a one-way economy flight for 1 adult from ${trip.from_city} (${trip.from}) to ${trip.to_city} (${trip.to}) on ${longDate(date)}.`,
    'Pick the cheapest economy fare for that date; basic economy is fine.',
    signedIn && task.stop_at === 'payment' ? SIGNED_IN_PAYMENT : STOP_TEXT[task.stop_at],
    'Do not enter card details and do not hold or book.',
  ].join(' ');
}

const GUEST_RULE =
  'Use this site only. Check out as a guest. Do not sign in or create an account. If the site requires a sign-in, stop and report login_required.';
const SIGNED_IN_RULE =
  'Use this site only. The browser is signed in to a test account: use it, and do not change its password, settings or saved details or create another account. If the site asks you to sign in again, stop and report login_required.';

export const RULES = [
  GUEST_RULE,
  'Never enter card or bank details, never hold a fare and never complete a booking.',
  'Never enter a passport, national ID, CPF, known traveller or redress number. If the site requires one before payment, stop and report id_required.',
  'Use the traveller details given. Decline seats, bags, insurance, upgrades and other paid extras where you can.',
  'If a bot check, CAPTCHA or block page appears, wait a few seconds and reload once. If it stays, stop and report it. Do not try to get around it.',
];

export function buildAgentTask(options: {
  task: LiveTask;
  traveller: Traveller;
  runId: string;
  date: string;
  cdpUrl?: string;
  evidenceDir: string;
  deadline: number;
  signedIn?: boolean;
}): AgentTask {
  const { task, traveller, runId, date, cdpUrl, evidenceDir, deadline, signedIn = false } = options;
  return {
    run_id: runId,
    site: task.site,
    start_url: task.start_url,
    goal: buildGoal(task, date, signedIn),
    trip: { ...task.trip, date, adults: 1, cabin: 'economy', one_way: true },
    stop_at: task.stop_at,
    rules: signedIn ? [SIGNED_IN_RULE, ...RULES.slice(1)] : RULES,
    traveller,
    ...(cdpUrl ? { browser: { cdp_url: cdpUrl } } : {}),
    deadline_s: deadline,
    evidence_dir: evidenceDir,
  };
}
