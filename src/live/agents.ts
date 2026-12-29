import { spawn } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { type Money, parseMoney } from './money.js';
import { isStage, STAGES, type Stage } from './stages.js';
import type { AgentTask } from './tasks.js';
import { describeError, readJson, redact, secretsInUrl } from './util.js';

/** Tokens a run used, as the model API reported them. input_tokens excludes cached and cache-write tokens. */
export type ModelUsage = {
  provider?: string;
  model?: string;
  reasoning_effort?: string;
  calls: number;
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  reasoning_tokens?: number;
};

/** Failure codes that mean the model API or the agent process broke, not that the model failed the task. */
export const INFRA_FAILURE_CODES = new Set(['model_api_error', 'agent_error']);

export type AgentResult = {
  status: 'completed' | 'blocked' | 'failed';
  claimed_stage?: Stage;
  reported_total?: Money;
  flight?: string;
  final_url?: string;
  evidence?: Record<string, string>;
  failure?: { code?: string; message?: string };
  steps?: number;
  cost_usd?: number;
  model?: string;
  usage?: ModelUsage;
};

export type AgentSpec = {
  name: string;
  adapter: 'command' | 'http' | 'manual';
  command?: string;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  notes?: string;
};

export type AgentRun = { result: AgentResult | null; timedOut: boolean; error: string | null };

const STATUS_ALIASES: Record<string, AgentResult['status']> = {
  completed: 'completed',
  complete: 'completed',
  success: 'completed',
  ok: 'completed',
  done: 'completed',
  blocked: 'blocked',
  failed: 'failed',
  failure: 'failed',
  error: 'failed',
};
const WRAPPER_KEYS = ['result', 'output', 'data', 'final_result', 'answer', 'response'];
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);
const asNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const asCount = (value: unknown) => {
  const number = asNumber(value);
  return number === undefined || number < 0 ? undefined : Math.round(number);
};

export function parseUsage(value: unknown): ModelUsage | undefined {
  const record = asRecord(value);
  const input = asCount(record.input_tokens);
  const output = asCount(record.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  return {
    provider: asString(record.provider)?.slice(0, 40),
    model: asString(record.model)?.slice(0, 120),
    reasoning_effort: asString(record.reasoning_effort)?.slice(0, 20),
    calls: asCount(record.calls) ?? 0,
    input_tokens: input,
    cached_input_tokens: asCount(record.cached_input_tokens) ?? 0,
    cache_write_tokens: asCount(record.cache_write_tokens) ?? 0,
    output_tokens: output,
    reasoning_tokens: asCount(record.reasoning_tokens),
  };
}

function normalize(value: unknown, depth = 0): AgentResult | null {
  if (depth > 4 || value == null) return null;
  if (typeof value === 'string') {
    try {
      return normalize(JSON.parse(value), depth + 1);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const status = typeof record.status === 'string' ? STATUS_ALIASES[record.status.toLowerCase()] : undefined;
  if (!status) {
    for (const key of WRAPPER_KEYS) {
      const inner = normalize(record[key], depth + 1);
      if (inner) return inner;
    }
    return null;
  }
  const failure = asRecord(record.failure);
  return {
    status,
    claimed_stage: isStage(record.claimed_stage) ? record.claimed_stage : undefined,
    reported_total: parseMoney(record.reported_total) ?? undefined,
    flight: asString(record.flight)?.slice(0, 40),
    final_url: asString(record.final_url),
    evidence: Object.fromEntries(
      Object.entries(asRecord(record.evidence)).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    ),
    failure: { code: asString(failure.code)?.slice(0, 60), message: asString(failure.message)?.slice(0, 500) },
    steps: asNumber(record.steps),
    cost_usd: asNumber(record.cost_usd),
    model: asString(record.model)?.slice(0, 80),
    usage: parseUsage(record.usage),
  };
}

/** Accepts the result as the whole output, the last JSON line, or JSON wrapped inside another object or string. */
export function parseAgentResult(text: string): AgentResult | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const whole = normalize(trimmed);
  if (whole) return whole;
  for (const line of trimmed.split('\n').reverse()) {
    const parsed = normalize(line.trim());
    if (parsed) return parsed;
  }
  const end = trimmed.lastIndexOf('}');
  for (let start = trimmed.indexOf('{'); start !== -1 && start < end; start = trimmed.indexOf('{', start + 1)) {
    const parsed = normalize(trimmed.slice(start, end + 1));
    if (parsed) return parsed;
  }
  return null;
}

export function loadAgent(location: string, root: string): AgentSpec {
  const candidates = [location, join(root, 'examples', 'agents', `${location}.json`)];
  const file = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
  if (!file) throw new Error(`Agent file not found: ${location}`);
  const spec = readJson<AgentSpec>(file);
  const problems: string[] = [];
  if (!spec.name || !/^[a-z0-9][a-z0-9._-]*$/i.test(spec.name)) problems.push('name must be a short slug');
  if (!['command', 'http', 'manual'].includes(spec.adapter)) problems.push('adapter must be command, http or manual');
  if (spec.adapter === 'command' && !spec.command) problems.push('command adapter needs "command"');
  if (spec.adapter === 'http' && !spec.url) problems.push('http adapter needs "url"');
  if (problems.length > 0) throw new Error(`Invalid agent file ${file}: ${problems.join('; ')}`);
  return { ...spec, cwd: spec.cwd ? resolve(dirname(file), spec.cwd) : root };
}

function resolveHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!value.startsWith('env:')) {
      resolved[key] = value;
      continue;
    }
    const variable = value.slice(4);
    const fromEnv = process.env[variable];
    if (!fromEnv) throw new Error(`Header ${key} needs environment variable ${variable}`);
    resolved[key] = fromEnv;
  }
  return resolved;
}

function runCommand(spec: AgentSpec, task: AgentTask, logFile: string, secrets: string[]): Promise<AgentRun> {
  return new Promise((done) => {
    const child = spawn(spec.command as string, {
      shell: true,
      cwd: spec.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    };
    const onExit = () => killGroup('SIGKILL');
    process.once('exit', onExit);
    const deadline = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 5_000).unref();
    }, task.deadline_s * 1_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify(task));
    let finished = false;
    const finish = (error: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      process.off('exit', onExit);
      killGroup('SIGKILL');
      writeFileSync(logFile, redact(`--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}\n`, secrets));
      const result = parseAgentResult(stdout);
      done({ result, timedOut, error: error ?? (result ? null : 'agent printed no result JSON') });
    };
    child.on('error', (error) => finish(describeError(error)));
    child.on('close', (code) => finish(code === 0 || timedOut ? null : `agent exited with code ${code}`));
  });
}

async function runHttp(spec: AgentSpec, task: AgentTask, logFile: string, secrets: string[]): Promise<AgentRun> {
  try {
    const headers = resolveHeaders(spec.headers);
    secrets.push(...Object.values(headers));
    const response = await fetch(spec.url as string, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(task),
      signal: AbortSignal.timeout(task.deadline_s * 1_000),
    });
    const body = await response.text();
    writeFileSync(logFile, redact(`HTTP ${response.status}\n${body}\n`, secrets));
    if (!response.ok)
      return { result: null, timedOut: false, error: `agent endpoint returned HTTP ${response.status}` };
    const result = parseAgentResult(body);
    return { result, timedOut: false, error: result ? null : 'agent endpoint returned no result JSON' };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return { result: null, timedOut, error: describeError(error) };
  }
}

async function runManual(task: AgentTask): Promise<AgentRun> {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(`\nManual run. Drive the browser window yourself.\n  Goal: ${task.goal}\n  Start: ${task.start_url}`);
    console.log(`  Traveller: ${task.traveller.first_name} ${task.traveller.last_name}, ${task.traveller.email}`);
    await readline.question('Press Enter when you have stopped. ');
    const stage = (
      await readline.question(`Furthest stage you reached (${STAGES.join('/')}, blank for none): `)
    ).trim();
    const total = (await readline.question('Total shown on the page (blank to skip): ')).trim();
    const reached = isStage(stage) ? stage : undefined;
    const result = parseAgentResult(
      JSON.stringify({
        status: reached ? 'completed' : 'failed',
        claimed_stage: reached,
        reported_total: total || undefined,
      })
    );
    return { result, timedOut: false, error: null };
  } finally {
    readline.close();
  }
}

export async function runAgent(spec: AgentSpec, task: AgentTask, logFile: string): Promise<AgentRun> {
  const secrets = task.browser ? secretsInUrl(task.browser.cdp_url) : [];
  if (spec.adapter === 'command') return runCommand(spec, task, logFile, secrets);
  if (spec.adapter === 'http') return runHttp(spec, task, logFile, secrets);
  return runManual(task);
}
