import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const FIXTURE_API_KEY = 'synthetic-team-probe-key';

export const NATIVE_ACP_FIXTURES = {
  opencode: {
    name: 'OpenCode', modelId: 'team-probe/open-code-probe', wireModel: 'open-code-probe',
    args: ['acp'], protocol: 'chat', toolPrefix: 'runtime-tools_',
  },
  'deepseek-harness': {
    name: 'DeepSeek Harness', modelId: '["deepseek-official","deepseek-flash"]', wireModel: 'deepseek-flash',
    args: ['--profile', 'acp'], protocol: 'messages', toolPrefix: 'mcp__runtime-tools__',
  },
  hermes: {
    name: 'Hermes', modelId: 'custom:gpt-4.1-mini', wireModel: 'gpt-4.1-mini',
    args: ['acp'], protocol: 'chat', toolPrefix: 'mcp__runtime_tools__',
  },
};

export async function nativeFixtureEnvironment(target, state, endpoint) {
  if (target === 'opencode') {
    const directory = path.join(state, 'opencode-config');
    await fs.mkdir(directory, { recursive: true });
    const provider = { 'team-probe': {
      name: 'OpenCode fixture', npm: '@ai-sdk/openai-compatible',
      options: { apiKey: FIXTURE_API_KEY, baseURL: `${endpoint}/v1` },
      models: { 'open-code-probe': { name: 'Fixture', tool_call: true,
        limit: { context: 131072, output: 4096 } } },
    } };
    await fs.writeFile(path.join(directory, 'opencode.jsonc'), `// Synthetic native config
      { "model": "${NATIVE_ACP_FIXTURES.opencode.modelId}", "provider": ${JSON.stringify(provider)}, }`);
    return { OPENCODE_CONFIG_DIR: directory, OPENCODE_CONFIG: '', OPENCODE_CONFIG_CONTENT: '' };
  }
  if (target === 'deepseek-harness') return { DEEPSEEK_BASE_URL: endpoint, DEEPSEEK_API_KEY: FIXTURE_API_KEY };
  assert.equal(target, 'hermes');
  const home = path.join(state, 'hermes-config');
  await fs.mkdir(home, { recursive: true });
  const { hostname, port } = new URL(endpoint);
  const slug = `${hostname}_${port}`.toUpperCase().replace(/[^A-Z0-9]+/gu, '_');
  const keyVar = `HERMES_CUSTOM_${slug}_API_KEY`;
  const model = NATIVE_ACP_FIXTURES.hermes.wireModel;
  await Promise.all([
    fs.writeFile(path.join(home, 'config.yaml'), JSON.stringify({
      model: { provider: 'custom', default: model, base_url: `${endpoint}/v1`,
        key_env: keyVar },
      providers: { 'hermes-probe': { api: `${endpoint}/v1`, default_model: model, key_env: keyVar,
        transport: 'openai_chat', models: { [model]: { context_length: 131072 } } } },
    })),
    fs.writeFile(path.join(home, '.env'), `${keyVar}=${FIXTURE_API_KEY}\n`),
  ]);
  return { HERMES_HOME: home };
}

/** Use the existing Team fixture tool vocabulary while checking the actual CLI surface. */
export function projectNativeFixtureRequest(spec, body, headers) {
  assert.equal(body.model, spec.wireModel);
  if (spec.protocol === 'chat')
    assert.ok(headers.authorization === `Bearer ${FIXTURE_API_KEY}`, 'Managed native ACP lost the configured provider credential.');
  const tools = (body.tools ?? []).map(tool => {
    const name = tool.function?.name ?? tool.name;
    assert.ok(name?.startsWith(spec.toolPrefix), `Unexpected native tool: ${name}`);
    return { name: `mcp__runtime-tools__${name.slice(spec.toolPrefix.length)}` };
  });
  const messages = spec.protocol === 'chat' ? (body.messages ?? []).map(message =>
    message.role === 'tool' ? { ...message, content: [{
      type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content,
    }] } : message) : body.messages;
  return { ...body, model: spec.modelId, tools, messages };
}

export function replyToNativeChatFixture(response, body, spec, turn, sequence) {
  const functionCalls = turn.content.filter(item => item.type === 'tool_use').map(item => {
    assert.match(item.name, /^mcp__runtime-tools__/u);
    return { id: item.id, type: 'function', function: {
      name: item.name.replace(/^mcp__runtime-tools__/u, spec.toolPrefix),
      arguments: JSON.stringify(item.input),
    } };
  });
  const text = turn.content.filter(item => item.type === 'text').map(item => item.text).join('');
  const message = { role: 'assistant', content: text || null,
    ...(functionCalls.length ? { tool_calls: functionCalls } : {}) };
  const finish_reason = functionCalls.length ? 'tool_calls' : 'stop';
  const common = { id: `fixture-${sequence}`, created: Math.floor(Date.now() / 1000), model: body.model };
  const usage = { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 };
  if (!body.stream) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ...common, object: 'chat.completion', usage,
      choices: [{ index: 0, message, finish_reason }] }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta, reason = null) => `data: ${JSON.stringify({ ...common,
    object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }],
    ...(reason ? { usage } : {}),
  })}\n\n`;
  response.end(chunk({ ...message, ...(functionCalls.length ? {
    tool_calls: functionCalls.map((call, index) => ({ index, ...call })),
  } : {}) }) + chunk({}, finish_reason) + 'data: [DONE]\n\n');
}
