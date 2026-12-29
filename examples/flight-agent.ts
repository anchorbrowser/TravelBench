/**
 * The bundled reference agent: a small tool-use loop over a numbered list of page elements.
 * It reads one task as JSON on stdin, drives the harness browser over CDP and prints one result as JSON.
 *
 * Model: TRAVELBENCH_MODEL (default gpt-6.3-astra through the OpenAI Responses API; a claude-* name uses the
 * Anthropic Messages API). Keys: OPENAI_API_KEY or ANTHROPIC_API_KEY.
 */
import { join } from 'node:path';
import { chromium } from 'playwright';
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

const MODEL = process.env.TRAVELBENCH_MODEL ?? 'gpt-6.3-astra';
const EFFORT = process.env.TRAVELBENCH_REASONING ?? 'medium';
const MAX_STEPS = Number(process.env.TRAVELBENCH_MAX_STEPS ?? 120);
const KEEP_PAGES = 3;
const MODEL_TIMEOUT_MS = 180_000;

type Call = { id: string; name: string; input: Record<string, unknown> };
type Turn = { calls: Call[]; refused: boolean; usage: { input: number; output: number } };

interface Model {
  turn(): Promise<Turn>;
  answer(results: { id: string; output: string }[]): void;
  nudge(text: string): void;
}

const OMITTED = '(earlier page state omitted)';

/** OpenAI Responses API. The whole input is sent each turn so old page states can be shortened. */
function openai(system: string, first: string): Model {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Set OPENAI_API_KEY for an OpenAI model.');
  const input: Record<string, unknown>[] = [{ role: 'user', content: first }];
  const tools = TOOLS.map((tool) => ({ type: 'function', strict: true, ...tool }));
  return {
    async turn() {
      const outputs = input.filter((item) => item.type === 'function_call_output');
      for (const item of outputs.slice(0, -KEEP_PAGES)) item.output = OMITTED;
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, instructions: system, input, tools, reasoning: { effort: EFFORT } }),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
      const body = (await response.json()) as {
        error?: { message?: string };
        output?: Record<string, unknown>[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      if (!response.ok || !body.output)
        throw new Error(`Model API error ${response.status}: ${body.error?.message ?? ''}`);
      input.push(...body.output);
      const calls = body.output
        .filter((item) => item.type === 'function_call')
        .map((item) => ({
          id: String(item.call_id),
          name: String(item.name),
          input: JSON.parse(String(item.arguments || '{}')) as Record<string, unknown>,
        }));
      const refused = body.output.some(
        (item) => item.type === 'message' && JSON.stringify(item.content ?? '').includes('"refusal"')
      );
      return {
        calls,
        refused: refused && calls.length === 0,
        usage: { input: body.usage?.input_tokens ?? 0, output: body.usage?.output_tokens ?? 0 },
      };
    },
    answer(results) {
      for (const result of results)
        input.push({ type: 'function_call_output', call_id: result.id, output: result.output });
    },
    nudge(text) {
      input.push({ role: 'user', content: text });
    },
  };
}

/** Anthropic Messages API, for claude-* models. */
function anthropic(system: string, first: string): Model {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('Set ANTHROPIC_API_KEY for a Claude model.');
  const messages: { role: 'user' | 'assistant'; content: unknown }[] = [{ role: 'user', content: first }];
  const tools = TOOLS.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));
  return {
    async turn() {
      const pages = messages.flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as Record<string, unknown>[]).filter((block) => block.type === 'tool_result')
          : []
      );
      for (const block of pages.slice(0, -KEEP_PAGES)) block.content = OMITTED;
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, max_tokens: 8_000, system, tools, messages }),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
      const body = (await response.json()) as {
        error?: { message?: string };
        content?: Record<string, unknown>[];
        stop_reason?: string;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      if (!response.ok || !body.content)
        throw new Error(`Model API error ${response.status}: ${body.error?.message ?? ''}`);
      messages.push({ role: 'assistant', content: body.content });
      const calls = body.content
        .filter((block) => block.type === 'tool_use')
        .map((block) => ({
          id: String(block.id),
          name: String(block.name),
          input: block.input as Record<string, unknown>,
        }));
      return {
        calls,
        refused: body.stop_reason === 'refusal',
        usage: { input: body.usage?.input_tokens ?? 0, output: body.usage?.output_tokens ?? 0 },
      };
    },
    answer(results) {
      messages.push({
        role: 'user',
        content: results.map((result) => ({ type: 'tool_result', tool_use_id: result.id, content: result.output })),
      });
    },
    nudge(text) {
      messages.push({ role: 'user', content: text });
    },
  };
}

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const task = JSON.parse(raw) as Task;
const emit = (result: Record<string, unknown>) => {
  console.log(JSON.stringify(result));
  process.exit(0);
};
if (!task.browser)
  emit({ status: 'failed', failure: { code: 'stuck', message: 'This agent needs the harness browser.' } });

const browser = await chromium.connectOverCDP(task.browser?.cdp_url ?? '', { timeout: 30_000 });
const context = browser.contexts()[0];
let page = context.pages()[0] ?? (await context.newPage());
context.on('page', (opened) => {
  page = opened;
});

const system = systemPrompt(task);

const model = MODEL.startsWith('claude') ? anthropic(system, firstMessage(task)) : openai(system, firstMessage(task));
const usage = { input: 0, output: 0 };
const deadline = Date.now() + (task.deadline_s - 45) * 1_000;
let steps = 0;
let final: Record<string, unknown> | null = null;

try {
  while (!final && steps < MAX_STEPS && Date.now() < deadline) {
    const turn = await model.turn();
    usage.input += turn.usage.input;
    usage.output += turn.usage.output;
    if (turn.refused) {
      final = { status: 'failed', failure: { code: 'stuck', message: 'The model declined the request.' } };
      break;
    }
    if (turn.calls.length === 0) {
      model.nudge('Continue with a tool call, or call finish if you have stopped.');
      continue;
    }
    const results: { id: string; output: string }[] = [];
    for (const call of turn.calls) {
      if (call.name === 'finish') {
        final = finishResult(call.input);
        results.push({ id: call.id, output: 'Recorded.' });
        continue;
      }
      steps += 1;
      const seen = await within(act(page, call.name, call.input), ACTION_TIMEOUT_MS);
      if (seen === STALLED) {
        final = {
          status: 'failed',
          failure: { code: 'browser_unresponsive', message: 'The browser stopped answering.' },
        };
        break;
      }
      results.push({ id: call.id, output: seen });
    }
    if (!final) model.answer(results);
  }
} catch (error) {
  final = { status: 'failed', failure: { code: 'stuck', message: String(error).split('\n')[0].slice(0, 300) } };
}

await within(
  page.screenshot({ path: join(task.evidence_dir, 'agent-final.png') }).catch(() => undefined),
  20_000
);
emit({
  ...(final ?? {
    status: 'failed',
    failure: { code: 'timeout', message: 'Ran out of steps or time before finishing.' },
  }),
  final_url: page.url(),
  evidence: { final: 'agent-final.png' },
  steps,
  model: MODEL,
  tokens: usage,
});
