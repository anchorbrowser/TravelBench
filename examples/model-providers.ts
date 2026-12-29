// biome-ignore-all lint/suspicious/noExplicitAny: provider responses are untyped JSON in four wire formats
// Model API adapters for examples/model-agent.ts. One interface, four wire formats, no SDKs.
// Every adapter keeps its own message history in the provider's native shape and never edits
// it: reasoning items, thinking signatures and thought signatures go back to the model as they
// came, and some providers reject a request whose earlier messages have changed.

export type ModelSpec = {
  label?: string;
  vendor?: string;
  provider: 'anthropic' | 'openai' | 'google' | 'fireworks' | 'openai-chat';
  model: string;
  effort?: string;
  temperature?: number | null;
  top_p?: number | null;
  max_tokens?: number;
  base_url?: string;
  api_key_env?: string;
  max_tokens_param?: string;
  echo_reasoning?: boolean;
};

// Sampling settings sent unless a models file entry overrides them. null means "do not send".
export const SAMPLING_DEFAULTS = { temperature: 1, top_p: 0.95, max_tokens: 131_072 };

export function withDefaults(spec: ModelSpec): ModelSpec {
  return { ...SAMPLING_DEFAULTS, ...spec };
}

const sampling = (spec: ModelSpec, topP = 'top_p') => ({
  ...(typeof spec.temperature === 'number' ? { temperature: spec.temperature } : {}),
  ...(typeof spec.top_p === 'number' ? { [topP]: spec.top_p } : {}),
});

export type ToolDef = { name: string; description: string; parameters: Record<string, unknown> };
export type ToolCall = { id: string; name: string; input: Record<string, unknown> };
export type ToolOutput = { id: string; name: string; text: string };
export type Turn = { calls: ToolCall[]; text: string; refused: string | null };

export type Usage = {
  calls: number;
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
};

export type ChatOptions = {
  system: string;
  tools: ToolDef[];
  firstUser: string;
  maxOutputTokens: number;
  callTimeoutMs: number;
  deadline: number;
  sessionKey: string;
  onCall?: (entry: Record<string, unknown>) => void;
};

export interface Chat {
  readonly usage: Usage;
  next(): Promise<Turn>;
  addToolOutputs(outputs: ToolOutput[]): void;
  addUser(text: string): void;
}

export class ModelApiError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'ModelApiError';
    this.status = status;
  }
}

// The run's own time limit ended a model call. The API did nothing wrong, so the run is a timeout.
export class DeadlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeadlineError';
  }
}

const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);
const BACKOFF_MS = [2_000, 5_000, 12_000, 25_000, 45_000];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
const asObject = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' ? (value as Record<string, any>) : {};

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function keyFor(spec: ModelSpec): string {
  const names = spec.api_key_env
    ? [spec.api_key_env]
    : {
        anthropic: ['ANTHROPIC_API_KEY'],
        openai: ['OPENAI_API_KEY'],
        google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
        fireworks: ['FIREWORKS_API_KEY'],
        'openai-chat': ['OPENAI_API_KEY'],
      }[spec.provider];
  const key = names.map((candidate) => process.env[candidate]).find(Boolean);
  if (!key) throw new ModelApiError(`${spec.provider} needs ${names.join(' or ')} in the environment.`);
  return key;
}

async function post(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  options: ChatOptions
): Promise<Record<string, any>> {
  let lastError: ModelApiError | null = null;
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    const left = options.deadline - Date.now();
    if (left < 5_000) {
      if (!lastError) throw new DeadlineError('No time left for another model call.');
      throw new ModelApiError(
        `Ran out of time while the model API kept failing. Last error: ${lastError.message}`,
        lastError.status
      );
    }
    // A call that can only be cut short by the run's deadline is the run's timeout, not an API failure.
    const cutByDeadline = left < options.callTimeoutMs;
    let retryAfterMs = 0;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.min(options.callTimeoutMs, left)),
      });
      const text = await response.text();
      if (response.ok) {
        try {
          return JSON.parse(text);
        } catch {
          lastError = new ModelApiError('The model API returned a body that is not JSON.', response.status);
        }
      } else {
        const detail = text.replace(/\s+/g, ' ').slice(0, 300);
        lastError = new ModelApiError(`HTTP ${response.status}: ${detail}`, response.status);
        if (!RETRY_STATUS.has(response.status)) throw lastError;
        retryAfterMs = Math.min(60_000, Number(response.headers.get('retry-after') ?? 0) * 1_000 || 0);
      }
    } catch (error) {
      if (error instanceof ModelApiError && error.status !== null && !RETRY_STATUS.has(error.status)) throw error;
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      if (timedOut && cutByDeadline && !lastError)
        throw new DeadlineError('The run ran out of time during a model call.');
      if (!(error instanceof ModelApiError))
        lastError = new ModelApiError(`Request failed: ${String(error).split('\n')[0].slice(0, 200)}`);
    }
    if (attempt < BACKOFF_MS.length) {
      const wait = Math.max(BACKOFF_MS[attempt], retryAfterMs);
      if (Date.now() + wait > options.deadline - 5_000) break;
      await sleep(wait);
    }
  }
  throw lastError ?? new ModelApiError('The model API was not called.');
}

abstract class BaseChat implements Chat {
  readonly usage: Usage = {
    calls: 0,
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
  };
  protected spec: ModelSpec;
  protected options: ChatOptions;

  constructor(spec: ModelSpec, options: ChatOptions) {
    this.spec = spec;
    this.options = options;
  }

  abstract next(): Promise<Turn>;
  abstract addToolOutputs(outputs: ToolOutput[]): void;
  abstract addUser(text: string): void;

  protected record(started: number, counts: Omit<Usage, 'calls'>, raw: unknown) {
    this.usage.calls += 1;
    this.usage.input_tokens += counts.input_tokens;
    this.usage.cached_input_tokens += counts.cached_input_tokens;
    this.usage.cache_write_tokens += counts.cache_write_tokens;
    this.usage.output_tokens += counts.output_tokens;
    this.usage.reasoning_tokens += counts.reasoning_tokens;
    this.options.onCall?.({ call: this.usage.calls, latency_ms: Date.now() - started, ...counts, raw_usage: raw });
  }
}

class AnthropicChat extends BaseChat {
  private messages: Record<string, any>[] = [];

  constructor(spec: ModelSpec, options: ChatOptions) {
    super(spec, options);
    this.messages.push({ role: 'user', content: options.firstUser });
  }

  async next(): Promise<Turn> {
    const started = Date.now();
    const body: Record<string, unknown> = {
      model: this.spec.model,
      max_tokens: this.spec.max_tokens ?? this.options.maxOutputTokens,
      ...sampling(this.spec),
      system: [{ type: 'text', text: this.options.system }],
      tools: this.options.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
      messages: this.messages,
      cache_control: { type: 'ephemeral' },
      ...(this.spec.effort ? { thinking: { type: 'adaptive' }, output_config: { effort: this.spec.effort } } : {}),
    };
    const headers = { 'x-api-key': keyFor(this.spec), 'anthropic-version': '2023-06-01' };
    const response = await post(
      `${this.spec.base_url ?? 'https://api.anthropic.com'}/v1/messages`,
      headers,
      body,
      this.options
    );
    const usage = asObject(response.usage);
    this.record(
      started,
      {
        input_tokens: count(usage.input_tokens),
        cached_input_tokens: count(usage.cache_read_input_tokens),
        cache_write_tokens: count(usage.cache_creation_input_tokens),
        output_tokens: count(usage.output_tokens),
        reasoning_tokens: count(asObject(usage.output_tokens_details).thinking_tokens),
      },
      usage
    );
    const content: Record<string, any>[] = Array.isArray(response.content) ? response.content : [];
    if (content.length > 0) this.messages.push({ role: 'assistant', content });
    return {
      calls: content
        .filter((block) => block.type === 'tool_use')
        .map((block) => ({ id: String(block.id), name: String(block.name), input: asObject(block.input) })),
      text: content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n'),
      refused: response.stop_reason === 'refusal' ? 'The model declined the request.' : null,
    };
  }

  addToolOutputs(outputs: ToolOutput[]) {
    this.messages.push({
      role: 'user',
      content: outputs.map((output) => ({ type: 'tool_result', tool_use_id: output.id, content: output.text })),
    });
  }

  addUser(text: string) {
    this.messages.push({ role: 'user', content: text });
  }
}

class OpenAIResponsesChat extends BaseChat {
  private input: Record<string, any>[] = [];

  constructor(spec: ModelSpec, options: ChatOptions) {
    super(spec, options);
    this.input.push({ role: 'user', content: options.firstUser });
  }

  async next(): Promise<Turn> {
    const started = Date.now();
    const body: Record<string, unknown> = {
      model: this.spec.model,
      instructions: this.options.system,
      input: this.input,
      tools: this.options.tools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: false,
      })),
      max_output_tokens: this.spec.max_tokens ?? this.options.maxOutputTokens,
      ...sampling(this.spec),
      store: false,
      include: ['reasoning.encrypted_content'],
      prompt_cache_key: this.options.sessionKey,
      ...(this.spec.effort ? { reasoning: { effort: this.spec.effort } } : {}),
    };
    const headers = { authorization: `Bearer ${keyFor(this.spec)}` };
    const response = await post(
      `${this.spec.base_url ?? 'https://api.openai.com/v1'}/responses`,
      headers,
      body,
      this.options
    );
    const usage = asObject(response.usage);
    const inputDetails = asObject(usage.input_tokens_details);
    const cached = count(inputDetails.cached_tokens);
    const written = count(inputDetails.cache_write_tokens);
    this.record(
      started,
      {
        input_tokens: Math.max(0, count(usage.input_tokens) - cached - written),
        cached_input_tokens: cached,
        cache_write_tokens: written,
        output_tokens: count(usage.output_tokens),
        reasoning_tokens: count(asObject(usage.output_tokens_details).reasoning_tokens),
      },
      usage
    );
    const output: Record<string, any>[] = Array.isArray(response.output) ? response.output : [];
    this.input.push(...output);
    const parts = output
      .filter((item) => item.type === 'message')
      .flatMap((item) => (Array.isArray(item.content) ? item.content : []));
    const refusal = parts.find((part: Record<string, any>) => part.type === 'refusal');
    const calls = output
      .filter((item) => item.type === 'function_call')
      .map((item) => ({ id: String(item.call_id), name: String(item.name), input: parseArguments(item.arguments) }));
    return {
      calls,
      text: parts
        .filter((part: Record<string, any>) => part.type === 'output_text')
        .map((part: Record<string, any>) => part.text)
        .join('\n'),
      refused:
        refusal && calls.length === 0
          ? String(refusal.refusal ?? 'The model declined the request.').slice(0, 200)
          : null,
    };
  }

  addToolOutputs(outputs: ToolOutput[]) {
    for (const output of outputs)
      this.input.push({ type: 'function_call_output', call_id: output.id, output: output.text });
  }

  addUser(text: string) {
    this.input.push({ role: 'user', content: text });
  }
}

const GOOGLE_BLOCKED = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

class GoogleChat extends BaseChat {
  private contents: Record<string, any>[] = [];

  constructor(spec: ModelSpec, options: ChatOptions) {
    super(spec, options);
    this.contents.push({ role: 'user', parts: [{ text: options.firstUser }] });
  }

  async next(): Promise<Turn> {
    const started = Date.now();
    const body = {
      systemInstruction: { parts: [{ text: this.options.system }] },
      contents: this.contents,
      tools: [
        {
          functionDeclarations: this.options.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parametersJsonSchema: tool.parameters,
          })),
        },
      ],
      generationConfig: {
        maxOutputTokens: this.spec.max_tokens ?? this.options.maxOutputTokens,
        ...sampling(this.spec, 'topP'),
        ...(this.spec.effort ? { thinkingConfig: { thinkingLevel: this.spec.effort } } : {}),
      },
    };
    const base = this.spec.base_url ?? 'https://generativelanguage.googleapis.com/v1beta';
    const response = await post(
      `${base}/models/${this.spec.model}:generateContent`,
      { 'x-goog-api-key': keyFor(this.spec) },
      body,
      this.options
    );
    const usage = asObject(response.usageMetadata);
    const cached = count(usage.cachedContentTokenCount);
    const thoughts = count(usage.thoughtsTokenCount);
    this.record(
      started,
      {
        input_tokens: Math.max(0, count(usage.promptTokenCount) - cached),
        cached_input_tokens: cached,
        cache_write_tokens: 0,
        output_tokens: count(usage.candidatesTokenCount) + thoughts,
        reasoning_tokens: thoughts,
      },
      usage
    );
    const candidate = asObject(response.candidates?.[0]);
    const parts: Record<string, any>[] = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
    if (parts.length > 0) this.contents.push({ role: 'model', parts });
    const blockReason =
      response.promptFeedback?.blockReason ??
      (GOOGLE_BLOCKED.has(candidate.finishReason) ? candidate.finishReason : null);
    const calls = parts.filter((part) => part.functionCall);
    return {
      calls: calls.map((part, index) => ({
        id: String(part.functionCall.id ?? `${part.functionCall.name}-${this.usage.calls}-${index}`),
        name: String(part.functionCall.name),
        input: asObject(part.functionCall.args),
      })),
      text: parts
        .filter((part) => typeof part.text === 'string' && !part.thought)
        .map((part) => part.text)
        .join('\n'),
      refused: blockReason && calls.length === 0 ? `The model declined the request (${blockReason}).` : null,
    };
  }

  addToolOutputs(outputs: ToolOutput[]) {
    const last = this.contents.at(-1);
    const ids = new Set(
      (last?.role === 'model' ? last.parts : [])
        .filter((part: Record<string, any>) => part.functionCall?.id)
        .map((part: Record<string, any>) => part.functionCall.id)
    );
    const parts = outputs.map((output) => ({
      functionResponse: {
        name: output.name,
        response: { output: output.text },
        ...(ids.has(output.id) ? { id: output.id } : {}),
      },
    }));
    this.contents.push({ role: 'user', parts });
  }

  addUser(text: string) {
    this.contents.push({ role: 'user', parts: [{ text }] });
  }
}

const CHAT_BASE: Record<string, string> = {
  fireworks: 'https://api.fireworks.ai/inference/v1',
  'openai-chat': 'https://api.openai.com/v1',
};

class OpenAIChatCompletions extends BaseChat {
  private messages: Record<string, any>[] = [];

  constructor(spec: ModelSpec, options: ChatOptions) {
    super(spec, options);
    this.messages.push({ role: 'system', content: options.system }, { role: 'user', content: options.firstUser });
  }

  async next(): Promise<Turn> {
    const started = Date.now();
    const body: Record<string, unknown> = {
      model: this.spec.model,
      messages: this.messages,
      tools: this.options.tools.map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      })),
      [this.spec.max_tokens_param ?? 'max_tokens']: this.spec.max_tokens ?? this.options.maxOutputTokens,
      ...sampling(this.spec),
      user: this.options.sessionKey,
      ...(this.spec.effort ? { reasoning_effort: this.spec.effort } : {}),
    };
    const headers = { authorization: `Bearer ${keyFor(this.spec)}`, 'x-session-affinity': this.options.sessionKey };
    const response = await post(
      `${this.spec.base_url ?? CHAT_BASE[this.spec.provider]}/chat/completions`,
      headers,
      body,
      this.options
    );
    const usage = asObject(response.usage);
    const cached = count(asObject(usage.prompt_tokens_details).cached_tokens);
    this.record(
      started,
      {
        input_tokens: Math.max(0, count(usage.prompt_tokens) - cached),
        cached_input_tokens: cached,
        cache_write_tokens: 0,
        output_tokens: count(usage.completion_tokens),
        reasoning_tokens: count(asObject(usage.completion_tokens_details).reasoning_tokens),
      },
      usage
    );
    const choice = asObject(response.choices?.[0]);
    const message = asObject(choice.message);
    const toolCalls: Record<string, any>[] = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    this.messages.push({
      role: 'assistant',
      content: typeof message.content === 'string' ? message.content : '',
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      ...(this.spec.echo_reasoning !== false && typeof message.reasoning_content === 'string'
        ? { reasoning_content: message.reasoning_content }
        : {}),
    });
    const refusal =
      typeof message.refusal === 'string' && message.refusal
        ? message.refusal
        : choice.finish_reason === 'content_filter'
          ? 'content filter'
          : null;
    return {
      calls: toolCalls.map((call, index) => ({
        id: String(call.id ?? `call-${this.usage.calls}-${index}`),
        name: String(call.function?.name),
        input: parseArguments(call.function?.arguments),
      })),
      text: typeof message.content === 'string' ? message.content : '',
      refused:
        refusal && toolCalls.length === 0 ? `The model declined the request (${String(refusal).slice(0, 160)}).` : null,
    };
  }

  addToolOutputs(outputs: ToolOutput[]) {
    for (const output of outputs) this.messages.push({ role: 'tool', tool_call_id: output.id, content: output.text });
  }

  addUser(text: string) {
    this.messages.push({ role: 'user', content: text });
  }
}

export function openChat(spec: ModelSpec, options: ChatOptions): Chat {
  if (spec.provider === 'anthropic') return new AnthropicChat(spec, options);
  if (spec.provider === 'openai') return new OpenAIResponsesChat(spec, options);
  if (spec.provider === 'google') return new GoogleChat(spec, options);
  if (spec.provider === 'fireworks' || spec.provider === 'openai-chat') return new OpenAIChatCompletions(spec, options);
  throw new ModelApiError(`Unknown provider "${String((spec as { provider?: string }).provider)}".`);
}
