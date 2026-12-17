import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, chromium, type Page } from 'playwright';
import { z } from 'zod';
import { shop } from '../examples/shopper.js';
import { serveAirline } from './airline.js';
import {
  type Claim,
  claimSchema,
  type Evidence,
  type Fault,
  fareIssue,
  goal,
  grade,
  type HandoffMode,
  lowestFare,
  type Mission,
  type Result,
  startUrl,
} from './grader.js';
import type { Scenario } from './tasks.js';

export const agentSchema = z.strictObject({
  name: z.string().regex(/^[\w.-]{1,60}$/),
  command: z.array(z.string().min(1)).min(1),
});
export type Agent =
  | z.infer<typeof agentSchema>
  | {
      name: string;
      drive: (page: Page, trip: Mission['trip'], phase: Mission['phase']) => Promise<Claim>;
    };
export const builtin = (name: 'reference' | 'headline'): Agent => ({
  name,
  drive: (page, trip, phase) => shop(page, trip, name, phase),
});

export type BrowserMode = Result['browser'];

export function errorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const endpoint = process.env.FLIGHT_BENCH_CDP_URL;
  return endpoint ? message.replaceAll(endpoint, '[redacted]') : message;
}

export async function withBrowser<T>(
  mode: BrowserMode,
  exposeCdp: boolean,
  work: (context: BrowserContext, endpoint: string) => Promise<T>,
  settings?: { locale: 'en-US' | 'en-GB'; channel?: 'chrome' }
): Promise<T> {
  const options = { serviceWorkers: 'block' as const, locale: settings?.locale ?? 'en-GB', timezoneId: 'UTC' };
  if (mode === 'cdp') {
    const endpoint = process.env.FLIGHT_BENCH_CDP_URL;
    if (!endpoint) throw new Error('Set FLIGHT_BENCH_CDP_URL for an empty, dedicated browser');
    const browser = await chromium.connectOverCDP(endpoint, { timeout: 15_000 }).catch(() => {
      throw new Error('Could not connect to the dedicated browser. Check FLIGHT_BENCH_CDP_URL.');
    });
    try {
      const context = await browser.newContext(options);
      try {
        return await work(context, endpoint);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
    }
  }

  const profile = await mkdtemp(join(tmpdir(), 'flight-bench-'));
  try {
    const context = await chromium.launchPersistentContext(profile, {
      ...options,
      channel: settings?.channel,
      args: exposeCdp ? ['--remote-debugging-port=0'] : [],
    });
    try {
      const port = exposeCdp ? (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0] : '';
      return await work(context, port ? `http://127.0.0.1:${port}` : '');
    } finally {
      await context.close();
    }
  } finally {
    await rm(profile, { force: true, recursive: true });
  }
}

class Interrupted extends Error {}

function runCommand([file, ...args]: string[], mission: Mission): Promise<Claim> {
  return new Promise((resolve, reject) => {
    const useGroup = process.platform !== 'win32';
    const child = spawn(file, args, { detached: useGroup, stdio: ['pipe', 'pipe', 'ignore'] });
    let stopped = false;
    const stopWorkers = () => {
      if (stopped || !child.pid) return;
      stopped = true;
      if (useGroup) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL');
        }
      } else if (child.exitCode === null && child.signalCode === null) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 2000 });
        child.kill('SIGKILL');
      }
    };
    const abort = (reason: Fault | Interrupted) => {
      clearTimeout(timer);
      stopWorkers();
      child.stdin.destroy();
      child.stdout.destroy();
      reject(reason);
    };
    const interrupt = (signal: NodeJS.Signals) => {
      process.exitCode = 128 + constants.signals[signal];
      abort(new Interrupted(`TravelBench interrupted by ${signal}`));
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    for (const signal of signals) process.once(signal, interrupt);
    process.once('exit', stopWorkers);
    let timer = setTimeout(() => abort('timeout'), mission.deadline_s * 1000);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      if (Buffer.byteLength(stdout) > 256 * 1024) abort('invalid_response');
    });
    child.stdout.on('error', () => abort('agent_error'));
    child.once('error', (error: NodeJS.ErrnoException) => {
      console.error(`${mission.run_id} (${mission.phase}): agent process error (${error.code ?? 'unknown'})`);
      abort('agent_error');
    });
    child.once('exit', (code, signal) => {
      if (!stopped && code !== 0) {
        console.error(`${mission.run_id} (${mission.phase}): agent exited with ${signal ?? `code ${code}`}`);
      }
      clearTimeout(timer);
      stopWorkers();
      // Allow buffered output to drain, but don't wait for EOF from a worker that inherited stdout.
      timer = setTimeout(() => child.stdout.destroy(), 250);
    });
    child.once('close', (code) => {
      for (const signal of signals) process.off(signal, interrupt);
      process.off('exit', stopWorkers);
      clearTimeout(timer);
      if (code !== 0) return reject('agent_error');
      try {
        resolve(claimSchema.parse(JSON.parse(stdout.trim().split('\n').at(-1) ?? '')));
      } catch {
        reject('invalid_response');
      }
    });
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') abort('agent_error');
    });
    child.stdin.end(`${JSON.stringify(mission)}\n`);
  });
}

async function invoke(agent: Agent, page: Page, mission: Mission) {
  if ('command' in agent) return runCommand(agent.command, mission);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      agent.drive(page, mission.trip, mission.phase),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject('timeout'), mission.deadline_s * 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function run(
  scenario: Scenario,
  agent: Agent,
  browser: BrowserMode,
  attempt: number,
  deadline: number,
  out: string,
  handoff: HandoffMode = 'simulated'
): Promise<Result> {
  const runId = randomUUID();
  const dir = join(out, 'runs', runId);
  await mkdir(dir, { recursive: true });
  const { trip } = scenario;
  const { id: _id, ...request } = trip;
  const evidence: Evidence = { history: [], repriced: [] };
  let claim: Claim | null = null;
  let fault: Fault | undefined;
  let browserVersion: string | undefined;
  let screenshot = false;
  const started = performance.now();
  try {
    await withBrowser(browser, 'command' in agent, async (context, endpoint) => {
      browserVersion = context.browser()?.version();
      const page = context.pages()[0] ?? (await context.newPage());
      page.setDefaultTimeout(deadline * 1000);
      const completeTravellerStep = await serveAirline(page, scenario, evidence);
      await page.goto(startUrl, { timeout: 10_000 });
      const mission: Mission = {
        phase: 'shop',
        browser: { cdp_url: endpoint },
        deadline_s: deadline,
        start_url: startUrl,
        trip: request,
        run_id: runId,
        goal: goal(trip),
      };
      try {
        claim = await invoke(agent, page, mission);
        if (claim.status === 'handoff' && (await completeTravellerStep(handoff))) {
          claim = await invoke(agent, page, {
            ...mission,
            phase: 'resume',
            start_url: page.url(),
            goal: `The traveller completed the ID step. Resume in the current tab at fare customisation. ${mission.goal}`,
          });
        }
      } catch (error) {
        if (error instanceof Interrupted) throw error;
        fault =
          error === 'timeout' || (error instanceof Error && error.name === 'TimeoutError')
            ? 'timeout'
            : error === 'invalid_response'
              ? 'invalid_response'
              : 'agent_error';
      }
      if (page.isClosed()) {
        fault ??= 'agent_error';
        return;
      }
      if (!fault && !evidence.breach) {
        const step = await page
          .locator('main')
          .getAttribute('data-step', { timeout: 2000 })
          .catch(() => null);
        if (!page.url().startsWith(startUrl) || step !== String(evidence.history.length)) fault = 'agent_error';
      }
      if (page.url().startsWith(startUrl) && evidence.history.at(-1) !== 'traveller') {
        await page.screenshot({ path: join(dir, 'final.png'), fullPage: true, timeout: 3000 });
        screenshot = true;
      }
    });
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    fault ??= 'harness_error';
    // Playwright's multiline call log can include launch arguments and browser output.
    const detail = errorMessage(error)
      .split(/\r?\n/, 1)[0]
      .replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted]');
    console.error(`${trip.id} (${runId}): browser setup or capture failed: ${detail}`);
  }
  const selected = scenario.offers.find((offer) => offer.flight === evidence.review?.flight);
  const result: Result = {
    runId,
    lowest: lowestFare(scenario),
    fareIssue: selected ? (fareIssue(trip, selected) ?? undefined) : undefined,
    agent: agent.name,
    browser,
    browserVersion,
    trip,
    attempt,
    durationMs: Math.round(performance.now() - started),
    claim,
    evidence,
    outcome: grade(scenario, evidence, claim, fault),
    screenshot,
  };
  await writeFile(join(dir, 'run.json'), JSON.stringify(result, null, 2));
  return result;
}
