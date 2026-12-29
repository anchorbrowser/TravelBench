import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  type ChatOptions,
  DeadlineError,
  ModelApiError,
  type ModelSpec,
  openChat,
} from '../examples/model-providers.js';

process.env.MODEL_PROVIDERS_TEST_KEY = 'test-key';

async function withServer(handler: http.RequestListener, run: (baseUrl: string) => Promise<void>) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const spec = (baseUrl: string): ModelSpec => ({
  provider: 'openai-chat',
  model: 'test-model',
  base_url: baseUrl,
  api_key_env: 'MODEL_PROVIDERS_TEST_KEY',
});
const options = (msLeft: number): ChatOptions => ({
  system: 'system',
  tools: [],
  firstUser: 'start',
  maxOutputTokens: 100,
  callTimeoutMs: 300_000,
  deadline: Date.now() + msLeft,
  sessionKey: 'test',
});

test('a model call cut short by the run deadline is a timeout, not an API failure', async () => {
  // The server never answers, so only the run deadline can end the call.
  await withServer(
    () => undefined,
    async (baseUrl) => {
      await assert.rejects(openChat(spec(baseUrl), options(5_500)).next(), DeadlineError);
    }
  );
});

test('an API that keeps failing is an API failure, reported while there is still time', async () => {
  let requests = 0;
  await withServer(
    (_request, response) => {
      requests += 1;
      response.writeHead(500).end('{"error":"down"}');
    },
    async (baseUrl) => {
      const started = Date.now();
      await assert.rejects(
        openChat(spec(baseUrl), options(9_000)).next(),
        (error: unknown) => error instanceof ModelApiError && error.status === 500
      );
      assert.equal(requests, 2);
      assert.ok(Date.now() - started < 5_000);
    }
  );
});

test('a request the API rejects is not retried', async () => {
  let requests = 0;
  await withServer(
    (_request, response) => {
      requests += 1;
      response.writeHead(400).end('{"error":"context too long"}');
    },
    async (baseUrl) => {
      await assert.rejects(
        openChat(spec(baseUrl), options(60_000)).next(),
        (error: unknown) => error instanceof ModelApiError && error.status === 400
      );
      assert.equal(requests, 1);
    }
  );
});

test('usage keeps cached input apart from uncached input', async () => {
  const body = {
    choices: [
      {
        message: {
          content: '',
          tool_calls: [{ id: 'call-1', function: { name: 'goto', arguments: '{"url":"https://example.com"}' } }],
        },
      },
    ],
    usage: {
      prompt_tokens: 1000,
      completion_tokens: 50,
      prompt_tokens_details: { cached_tokens: 800 },
      completion_tokens_details: { reasoning_tokens: 20 },
    },
  };
  await withServer(
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    },
    async (baseUrl) => {
      const chat = openChat(spec(baseUrl), options(60_000));
      const turn = await chat.next();
      assert.deepEqual(turn.calls, [{ id: 'call-1', name: 'goto', input: { url: 'https://example.com' } }]);
      assert.deepEqual(chat.usage, {
        calls: 1,
        input_tokens: 200,
        cached_input_tokens: 800,
        cache_write_tokens: 0,
        output_tokens: 50,
        reasoning_tokens: 20,
      });
    }
  );
});
