/**
 * The agent for comparing models: the page reader, tools, prompt and step limit of the reference agent, with the
 * model behind an adapter (model-providers.ts). It keeps the whole history of a run and never edits it, because
 * some providers reject a request whose earlier messages have changed. It reports the tokens each run used, so
 * every model can be priced the same way.
 *
 *   TRAVELBENCH_MODEL=claude-opus-5-6 tsx examples/model-agent.ts < task.json
 *
 * TRAVELBENCH_MODEL is a key of examples/models.json. TRAVELBENCH_MODELS points at another models file.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import {
  type Chat,
  ModelApiError,
  type ModelSpec,
  openChat,
  SAMPLING_DEFAULTS,
  type ToolOutput,
  withDefaults,
} from './model-providers.js';
import {
  ACTION_TIMEOUT_MS,
  act,
  finishResult,
  firstMessage,
  STALLED,
  systemPrompt,
  type Task,
  TOOLS,
  within,
} from './page.js';

const MODEL_KEY = process.env.TRAVELBENCH_MODEL ?? '';
const MODELS_FILE = resolve(process.env.TRAVELBENCH_MODELS ?? join(import.meta.dirname, 'models.json'));
const MAX_STEPS = Number(process.env.TRAVELBENCH_MAX_STEPS ?? 120);
const MODEL_TIMEOUT_MS = 300_000;
const IDLE_TURNS = 3;

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const task = JSON.parse(raw) as Task;
function emit(result: Record<string, unknown>): never {
  console.log(JSON.stringify(result));
  process.exit(0);
}
const failed = (code: string, message: string) => ({ status: 'failed', failure: { code, message } });

if (!task.browser) emit(failed('stuck', 'This agent needs the harness browser.'));
if (!existsSync(MODELS_FILE)) emit(failed('model_api_error', `Models file not found: ${MODELS_FILE}`));
const entry = (JSON.parse(readFileSync(MODELS_FILE, 'utf8')) as Record<string, ModelSpec>)[MODEL_KEY];
if (!entry) emit(failed('model_api_error', `No model "${MODEL_KEY}" in ${MODELS_FILE}. Set TRAVELBENCH_MODEL.`));
const spec = withDefaults(entry);

const browser = await chromium.connectOverCDP(task.browser?.cdp_url ?? '', { timeout: 30_000 });
const context = browser.contexts()[0];
let page = context.pages()[0] ?? (await context.newPage());
context.on('page', (opened) => {
  page = opened;
});

const deadline = Date.now() + (task.deadline_s - 45) * 1_000;
const callLog = join(task.evidence_dir, 'model-calls.jsonl');
let chat: Chat | null = null;
let steps = 0;
let idle = 0;
let final: Record<string, unknown> | null = null;

try {
  chat = openChat(spec, {
    system: systemPrompt(task),
    tools: TOOLS,
    firstUser: firstMessage(task),
    maxOutputTokens: SAMPLING_DEFAULTS.max_tokens,
    callTimeoutMs: MODEL_TIMEOUT_MS,
    deadline,
    sessionKey: task.run_id ?? crypto.randomUUID(),
    onCall: (call) => appendFileSync(callLog, `${JSON.stringify(call)}\n`),
  });
  while (!final && steps < MAX_STEPS && Date.now() < deadline) {
    const turn = await chat.next();
    if (turn.refused) {
      final = failed('refused', turn.refused);
      break;
    }
    if (turn.calls.length === 0) {
      idle += 1;
      if (idle >= IDLE_TURNS) {
        final = failed('no_tool_call', `The model answered ${IDLE_TURNS} times in a row without a tool call.`);
        break;
      }
      chat.addUser('Continue with a tool call, or call finish if you have stopped.');
      continue;
    }
    idle = 0;
    const outputs: ToolOutput[] = [];
    for (const call of turn.calls) {
      if (final) {
        outputs.push({ id: call.id, name: call.name, text: 'Skipped. The task has already ended.' });
        continue;
      }
      if (call.name === 'finish') {
        final = finishResult(call.input);
        outputs.push({ id: call.id, name: call.name, text: 'Recorded.' });
        continue;
      }
      steps += 1;
      const seen = await within(act(page, call.name, call.input), ACTION_TIMEOUT_MS);
      if (seen === STALLED) {
        final = failed('browser_unresponsive', 'The browser stopped answering.');
        outputs.push({ id: call.id, name: call.name, text: 'The browser stopped answering.' });
        continue;
      }
      outputs.push({ id: call.id, name: call.name, text: seen });
    }
    chat.addToolOutputs(outputs);
  }
} catch (error) {
  final =
    error instanceof ModelApiError
      ? failed('model_api_error', error.message)
      : failed('agent_error', String(error).split('\n')[0].slice(0, 300));
}

await within(
  page.screenshot({ path: join(task.evidence_dir, 'agent-final.png') }).catch(() => undefined),
  20_000
);
const usage = chat?.usage;
emit({
  ...(final ?? failed('timeout', 'Ran out of steps or time before finishing.')),
  final_url: page.url(),
  evidence: { final: 'agent-final.png' },
  steps,
  model: spec.model,
  usage: usage ? { provider: spec.provider, model: spec.model, reasoning_effort: spec.effort, ...usage } : undefined,
});
