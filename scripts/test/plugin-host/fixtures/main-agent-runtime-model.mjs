import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';

import {
  NATIVE_ACP_FIXTURES,
  nativeFixtureEnvironment,
} from '../../../../plugins/extensions/acpx/scripts/probe-native-acp-fixture.mjs';
import { createCodexProbeFixture } from '../../../../plugins/extensions/acpx/scripts/probe-codex-gateway-runtime.mjs';

const fixtureApiKey = 'desktop-main-runtime-fixture';
const haikuVersion = 'claude-haiku-4-5-20251001';

export const mainAgentRuntimeScenarios = {
  claude: {
    name: 'Claude',
    executableName: 'claude.exe',
    protocol: 'messages',
    modelId: 'haiku',
    wireModel: haikuVersion,
    alternateModelLabel: haikuVersion,
  },
  codex: {
    name: 'Codex',
    executableName: 'codex.exe',
    protocol: 'responses',
    modelId: 'gpt-5.4',
    wireModel: 'gpt-5.4',
  },
  opencode: { ...NATIVE_ACP_FIXTURES.opencode, executableName: 'opencode.exe' },
  'deepseek-harness': { ...NATIVE_ACP_FIXTURES['deepseek-harness'], executableName: 'dsh.cmd' },
  hermes: { ...NATIVE_ACP_FIXTURES.hermes, executableName: 'python.exe' },
};

export async function mainRuntimeEnvironment({ target, executable, home, endpoint }) {
  const isolatedNetwork = {
    HTTP_PROXY: endpoint,
    HTTPS_PROXY: endpoint,
    NO_PROXY: '127.0.0.1,localhost',
  };
  if (target === 'claude') {
    return {
      ...isolatedNetwork,
      ANTHROPIC_BASE_URL: endpoint + '/external',
      ANTHROPIC_API_KEY: fixtureApiKey,
      ANTHROPIC_MODEL: 'sonnet',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: haikuVersion,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_EXECUTABLE: executable,
      CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
      DISABLE_ERROR_REPORTING: '1',
      DISABLE_TELEMETRY: '1',
    };
  }
  if (target === 'codex') {
    return { ...isolatedNetwork, ...createCodexProbeFixture().environment({ endpoint, executable, state: home }) };
  }
  return {
    ...isolatedNetwork,
    ...await nativeFixtureEnvironment(target, home, endpoint + '/external'),
    ...(target === 'hermes' ? { HERMES_PYTHON_EXECUTABLE: executable } : {}),
  };
}

const protocolPath = { chat: '/chat/completions', messages: '/messages', responses: '/responses' };

export function createMainRuntimeModelFixture({ scenario, expectedPrompts, reply }) {
  const calls = { application: 0, external: 0 };
  const promptedModels = new Map();
  const server = createServer(async (request, response) => {
    const { hostname, pathname } = new URL(request.url, 'http://127.0.0.1');
    const route = pathname.startsWith('/external/') || pathname === '/v1/responses'
      ? 'external' : 'application';
    const protocol = route === 'application' ? 'chat' : scenario.protocol;
    if (hostname !== '127.0.0.1' || request.method !== 'POST') return response.writeHead(404).end();
    if (protocol === 'messages' && pathname.endsWith('/messages/count_tokens')) {
      return response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"input_tokens":1}');
    }
    if (!pathname.endsWith(protocolPath[protocol])) return response.writeHead(404).end();

    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const messages = protocol === 'responses' ? payload.input : payload.messages;
      const userText = typeof messages === 'string' ? messages : (messages ?? [])
        .filter(message => message.role === 'user')
        .map(({ content }) => Array.isArray(content)
          ? content.map(part => part.text).filter(text => typeof text === 'string').join('\n')
          : typeof content === 'string' ? content : '').join('\n');
      // A CLI can append user-role context after the current prompt.
      const prompt = userText.match(/\bfixture-main-[a-z-]+\b/gu)?.at(-1);
      const expected = expectedPrompts[route].includes(prompt);
      if (expected) {
        const models = promptedModels.get(prompt) ?? new Set();
        models.add(payload.model);
        promptedModels.set(prompt, models);
      }

      const content = expected ? reply(prompt) : 'fixture-unexpected-prompt';
      const fields = { id: 'fixture-' + route + '-' + (++calls[route]), created: 1, model: payload.model };
      if (protocol === 'chat') replyWithChat(response, payload.stream, fields, content);
      if (protocol === 'messages') replyWithMessages(response, fields, content);
      if (protocol === 'responses') replyWithResponses(response, fields, content);
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  // Refuse CONNECT requests from native clients instead of forwarding traffic.
  server.on('connect', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  return {
    server,
    async listen() {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      return 'http://127.0.0.1:' + server.address().port;
    },
    verify(applicationModel) {
      for (const [route, prompts] of Object.entries(expectedPrompts)) {
        const model = route === 'application' ? applicationModel : scenario.wireModel;
        for (const prompt of prompts) {
          assert.deepEqual([...(promptedModels.get(prompt) ?? [])], [model], 'Wire model for ' + prompt);
        }
      }
      return { calls, models: Object.fromEntries([...promptedModels].map(([prompt, ids]) => [prompt, [...ids]])) };
    },
  };
}

function replyWithChat(response, stream, fields, content) {
  if (!stream) {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ ...fields, object: 'chat.completion', choices: [
      { index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' },
    ] }));
    return;
  }
  response.setHeader('Content-Type', 'text/event-stream');
  const write = (delta, finish_reason = null) => response.write('data: ' + JSON.stringify({
    ...fields, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n');
  write({ role: 'assistant' });
  write({ content });
  write({}, 'stop');
  response.end('data: [DONE]\n\n');
}

function respondWithEvents(response, events) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const event of events) {
    response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  }
  response.end();
}

function replyWithMessages(response, { id, model }, text) {
  respondWithEvents(response, [
    { type: 'message_start', message: { id, model, type: 'message', role: 'assistant', content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);
}

function replyWithResponses(response, { id, model }, text) {
  const item = { type: 'message', id: id + '-item', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
  respondWithEvents(response, [
    { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, model, status: 'completed', output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
  ]);
}
