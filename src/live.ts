import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { googleFlights } from './google-flights.js';
import { airline } from './live-airlines.js';
import { writeLiveReport } from './live-report.js';
import { type BrowserMode, withBrowser } from './run.js';

export type LiveTask = {
  site: string;
  from: string;
  to: string;
  date: string;
  currency: 'USD' | 'GBP';
  url: string;
};

export const liveRoutes = [
  { site: 'google.com', from: 'SFO', to: 'SEA', currency: 'USD', url: 'https://www.google.com/travel/flights' },
  { site: 'jetblue.com', from: 'JFK', to: 'FLL', currency: 'USD', url: 'https://www.jetblue.com/' },
  { site: 'southwest.com', from: 'LAX', to: 'LAS', currency: 'USD', url: 'https://www.southwest.com/' },
  { site: 'easyjet.com', from: 'LGW', to: 'AMS', currency: 'GBP', url: 'https://www.easyjet.com/en/' },
] as const;

const quoteSchema = z.strictObject({
  airline: z.string().trim().min(1).max(80),
  flight: z.string().regex(/^[A-Z0-9]{2,3}\s?\d{1,4}$/i),
  depart: z.iso.time({ precision: -1 }),
  arrive: z.iso.time({ precision: -1 }),
  amount: z.int().positive(),
  currency: z.enum(['USD', 'GBP']),
  nonstop: z.literal(true),
});
export type FlightQuote = z.infer<typeof quoteSchema>;
const stages = ['form', 'submitted', 'results', 'detail', 'selection'] as const;
type Stage = (typeof stages)[number];
export type Capture = (stage: Stage, evidence: string) => Promise<void>;

export type LiveRun = {
  id: string;
  task: LiveTask;
  attempt: number;
  startedAt: string;
  durationMs: number;
  browser: BrowserMode;
  channel?: 'chrome';
  browserVersion?: string;
  httpStatus?: number;
  evidence: { stage: Stage; text: string; at: string; screenshot: boolean }[];
  final: boolean;
  quote?: FlightQuote;
  outcome:
    | 'harness_error'
    | 'challenge'
    | 'site_error'
    | 'login_required'
    | 'navigation_blocked'
    | 'form_unverified'
    | 'results_unverified'
    | 'detail_only'
    | 'selection_verified'
    | 'timeout';
};

function stopReason(text: string, status?: number): LiveRun['outcome'] | undefined {
  if (
    /captcha|verify (?:that )?you|unusual traffic|access denied|enter the characters|are you (?:a )?human|real user|human side/i.test(
      text
    )
  )
    return 'challenge';
  if (/sign in to (?:continue|search)|login required/i.test(text)) return 'login_required';
  if (
    (status && status >= 400) ||
    /unable to process your request|something (?:has gone|went) wrong|temporarily unavailable|we found some errors/i.test(
      text
    )
  )
    return 'site_error';
}

async function attempt(
  task: LiveTask,
  browser: BrowserMode,
  repeat: number,
  out: string,
  channel?: 'chrome'
): Promise<LiveRun> {
  const started = Date.now();
  const result: LiveRun = {
    id: randomUUID(),
    task,
    browser,
    channel,
    attempt: repeat,
    startedAt: new Date(started).toISOString(),
    durationMs: 0,
    evidence: [],
    final: false,
    outcome: 'harness_error',
  };
  const dir = join(out, 'runs', result.id);
  await mkdir(dir, { recursive: true });
  try {
    await withBrowser(
      browser,
      false,
      async (context) => {
        result.browserVersion = context.browser()?.version();
        const page = context.pages()[0] ?? (await context.newPage());
        page.setDefaultTimeout(10000);
        let blocked = false;
        const origin = new URL(task.url).origin;
        await context.route('**/*', (route) => {
          const req = route.request();
          const url = new URL(req.url());
          if (
            req.isNavigationRequest() &&
            !req.frame().parentFrame() &&
            (url.origin !== origin ||
              (task.site === 'google.com' &&
                !url.pathname.startsWith('/travel/flights') &&
                url.pathname !== '/sgsync' &&
                !url.pathname.startsWith('/sorry/')))
          ) {
            blocked = true;
            return route.abort();
          }
          if (
            !['GET', 'HEAD', 'OPTIONS'].includes(req.method()) &&
            /\/(?:payments?|purchase|orders?|reservations?|ticketing|hold|checkout|passengers?)(?:\/|$)/i.test(
              url.pathname
            )
          ) {
            return route.abort();
          }
          return route.continue();
        });
        page.on('response', (response) => {
          if (response.request().isNavigationRequest() && response.frame() === page.mainFrame())
            result.httpStatus = response.status();
        });
        const capture: Capture = async (stage, text) => {
          if (stage !== stages[result.evidence.length] || new URL(page.url()).origin !== origin)
            throw new Error('Unexpected browser stage');
          const clean = text
            .replace(/https?:\/\/\S+/gi, '[link]')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 1200);
          // The first response may already display a challenge with client-specific identifiers.
          const screenshot = stage !== 'submitted';
          if (screenshot) await page.screenshot({ path: join(dir, `${stage}.png`), timeout: 5000 });
          result.evidence.push({ stage, text: clean, at: new Date().toISOString(), screenshot });
        };
        let timedOut = false;
        try {
          await page.goto(task.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
          const entry = await page.locator('body').innerText();
          if (!stopReason(entry, result.httpStatus)) {
            const driver = task.site === 'google.com' ? googleFlights : airline;
            const quote = quoteSchema.safeParse(await driver(page, task, capture));
            if (
              quote.success &&
              quote.data.currency === task.currency &&
              result.evidence.some((step) => step.stage === 'detail')
            ) {
              result.quote = quote.data;
            }
          }
        } catch (error) {
          timedOut = error instanceof Error && error.name === 'TimeoutError';
        }
        const text = await page
          .locator('body')
          .innerText({ timeout: 3000 })
          .catch(() => '');
        const reason = stopReason(`${await page.title().catch(() => '')} ${text}`, result.httpStatus);
        const last = result.evidence.at(-1)?.stage;
        if (reason) result.outcome = reason;
        else if (blocked) result.outcome = 'navigation_blocked';
        else if (result.quote) result.outcome = last === 'selection' ? 'selection_verified' : 'detail_only';
        else if (timedOut) result.outcome = 'timeout';
        else result.outcome = result.evidence.length < 2 ? 'form_unverified' : 'results_unverified';
        if (page.url().startsWith(`${origin}/`) && !blocked && reason !== 'challenge' && reason !== 'login_required') {
          result.final = await page.screenshot({ path: join(dir, 'final.png'), timeout: 5000 }).then(
            () => true,
            () => false
          );
        }
      },
      { channel, locale: task.currency === 'USD' ? 'en-US' : 'en-GB' }
    );
  } catch {
    result.outcome = 'harness_error';
  }
  result.durationMs = Date.now() - started;
  await writeFile(join(dir, 'run.json'), JSON.stringify(result, null, 2));
  return result;
}

export async function runLive(
  site: string,
  date: string,
  browser: BrowserMode,
  repeats: number,
  out: string,
  channel?: string
) {
  if (channel !== undefined && (channel !== 'chrome' || browser !== 'local'))
    throw new Error('Only --channel chrome with --browser local is supported');
  const routes = liveRoutes.filter((route) => site === 'all' || route.site === site);
  if (!routes.length) throw new Error(`Select --site ${liveRoutes.map((r) => r.site).join(', ')} or all`);
  if (!z.iso.date().safeParse(date).success || date <= new Date().toISOString().slice(0, 10))
    throw new Error('Specify a future --date YYYY-MM-DD');
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3) throw new Error('Expected --runs 1–3 per site');
  const tasks = routes.map((route) => {
    const url = new URL(route.url);
    if (route.site === 'google.com') {
      const day = new Date(`${date}T12:00Z`)
        .toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' })
        .replace(',', '');
      url.search = new URLSearchParams({
        q: `One way nonstop economy flights from ${route.from} to ${route.to} on ${day} for 1 adult`,
        hl: 'en',
        gl: 'US',
        curr: 'USD',
      }).toString();
    }
    return { ...route, date, url: url.href };
  });
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out);
  await writeFile(
    join(out, 'manifest.json'),
    JSON.stringify(
      {
        track: 'live-search',
        browser,
        channel,
        repeats,
        tasks,
        adults: 1,
        trip: 'one-way',
        cabin: 'economy',
        nonstop: true,
      },
      null,
      2
    )
  );
  const results: LiveRun[] = [];
  for (const task of tasks) {
    for (let i = 1; i <= repeats; i++) {
      const run = await attempt(task, browser, i, out, channel);
      await appendFile(join(out, 'results.jsonl'), `${JSON.stringify(run)}\n`);
      results.push(run);
      console.log(`${task.site} · ${task.from} → ${task.to} · ${i}/${repeats} · ${run.outcome}`);
      if (['challenge', 'login_required', 'navigation_blocked', 'harness_error'].includes(run.outcome)) break;
    }
  }
  await writeLiveReport(out, results);
  console.log(`${results.length} live searches · ${join(out, 'report.html')}`);
  if (results.some((run) => run.outcome === 'harness_error')) process.exitCode = 1;
}
