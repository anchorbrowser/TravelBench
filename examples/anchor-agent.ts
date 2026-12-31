/**
 * Anchor's own agent. The task goes to perform-web-task, which runs it in the browser session the harness opened,
 * so the probe watches it like any other agent. The model runs on Anchor's side: this agent needs no model key,
 * only ANCHORBROWSER_API_KEY, and Anchor bills the run to that key in credits, per AI step.
 *
 *   TRAVELBENCH_MODEL=anchor-gpt-6.3-astra tsx examples/anchor-agent.ts < task.json
 *
 * TRAVELBENCH_MODEL is a key of examples/anchor-models.json. Left out, Anchor picks its default agent and model.
 * TRAVELBENCH_MODELS points at another models file. The agent needs the anchor backend (--browser anchor): it
 * reads the session from the browser address the harness hands it.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type AnchorModel, readAnswer, sessionIdOf, taskRequest } from './anchor-task.js';
import type { Task } from './page.js';

// TRAVELBENCH_ANCHOR_API points the agent at another API address, which the tests use.
const API = (process.env.TRAVELBENCH_ANCHOR_API ?? 'https://api.anchorbrowser.io').replace(/\/+$/, '');
const KEY = process.env.ANCHORBROWSER_API_KEY ?? '';
const MODEL_KEY = process.env.TRAVELBENCH_MODEL ?? '';
const MODELS_FILE = resolve(process.env.TRAVELBENCH_MODELS ?? join(import.meta.dirname, 'anchor-models.json'));
const MAX_STEPS = Number(process.env.TRAVELBENCH_MAX_STEPS ?? 120);
const POLL_MS = Number(process.env.TRAVELBENCH_ANCHOR_POLL_MS ?? 5_000);
// How many status calls in a row may fail before the run is given up: about a minute at the usual pace.
const MAX_MISSES = 12;

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const task = JSON.parse(raw) as Task;
function emit(result: Record<string, unknown>): never {
  console.log(JSON.stringify(result));
  process.exit(0);
}
// Nothing that reaches the result or the log may carry the key.
const clean = (text: string) => (KEY ? text.split(KEY).join('[key]') : text).slice(0, 300);
const failed = (code: string, message: string) => ({ status: 'failed', failure: { code, message: clean(message) } });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const sessionId = sessionIdOf(task.browser?.cdp_url);
if (!sessionId) emit(failed('agent_error', 'This agent runs in an Anchor session. Use --browser anchor.'));
if (!KEY) emit(failed('agent_error', 'ANCHORBROWSER_API_KEY is not set.'));
let entry: AnchorModel = {};
if (MODEL_KEY) {
  if (!existsSync(MODELS_FILE)) emit(failed('agent_error', `Models file not found: ${MODELS_FILE}`));
  const found = (JSON.parse(readFileSync(MODELS_FILE, 'utf8')) as Record<string, AnchorModel>)[MODEL_KEY];
  if (!found) emit(failed('agent_error', `No model "${MODEL_KEY}" in ${MODELS_FILE}. Set TRAVELBENCH_MODEL.`));
  entry = found;
}

const deadline = Date.now() + (task.deadline_s - 45) * 1_000;
const headers = { 'anchor-api-key': KEY, 'content-type': 'application/json' };
const outOfTime = () => failed('timeout', 'The agent was still working at the time limit.');
// The harness stops an agent that runs past the task's time limit, and ends the session, which ends the task.
process.once('SIGTERM', () => emit(outOfTime()));

const start = await fetch(`${API}/v1/tools/perform-web-task?sessionId=${encodeURIComponent(sessionId)}`, {
  method: 'POST',
  headers,
  body: JSON.stringify(taskRequest(task, entry, MAX_STEPS)),
  signal: AbortSignal.timeout(60_000),
}).catch((error: unknown) =>
  emit(failed('agent_error', `perform-web-task could not be reached: ${String(error).split('\n')[0]}`))
);
const startText = await start.text();
const startData = (() => {
  try {
    const parsed = asRecord(JSON.parse(startText));
    return asRecord(parsed.data ?? parsed);
  } catch {
    return {};
  }
})();
const workflow = typeof startData.workflow_id === 'string' ? startData.workflow_id : '';
if (!start.ok || !workflow) {
  emit(failed('agent_error', `perform-web-task did not start the task (HTTP ${start.status}): ${startText}`));
}
console.error(`[anchor-agent] task started on ${entry.model ?? "Anchor's default model"}`);

let last: Record<string, unknown> | null = null;
let misses = 0;
while (!last && Date.now() < deadline) {
  await sleep(POLL_MS);
  const answer = await fetch(`${API}/v1/tools/perform-web-task/${encodeURIComponent(workflow)}/status`, {
    headers,
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  const body = answer?.ok ? asRecord(await answer.json().catch(() => null)) : {};
  const data = asRecord(body.data ?? body);
  if (typeof data.status !== 'string') {
    misses += 1;
    if (misses >= MAX_MISSES) {
      const seen = answer ? `HTTP ${answer.status}` : 'no answer';
      emit(failed('agent_error', `The task's status could not be read ${misses} times in a row (last: ${seen}).`));
    }
    continue;
  }
  misses = 0;
  if (data.status.toUpperCase() !== 'RUNNING') last = data;
}
if (!last) emit(outOfTime());

// What Anchor answered, without the session: for reading a run afterwards.
writeFileSync(
  join(task.evidence_dir, 'anchor-answer.json'),
  `${JSON.stringify({ status: last.status, result: last.result, error: last.error }, null, 2)}\n`
);
console.error(`[anchor-agent] task ended: ${String(last.status)}`);
const result = readAnswer(last);
// A task that ended with no answer and no step may have lost its session to a limit. The session says which.
// Its answer also holds the account's key, so only the one field is read and nothing of it is logged.
if ((result.failure as { code?: string } | undefined)?.code !== 'agent_error') emit(result);
const session = await fetch(`${API}/v1/sessions/${encodeURIComponent(sessionId)}`, {
  headers,
  signal: AbortSignal.timeout(30_000),
})
  .then((answer) => (answer.ok ? answer.json() : null))
  .catch(() => null);
const exitReason = asRecord(asRecord(session).data).exit_reason;
emit(readAnswer(last, typeof exitReason === 'string' ? exitReason : null));
