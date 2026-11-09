// Actual ordinary Gateway acceptance fixture for the locked Codex adapter/CLI.
// All model traffic and the explicitly configured provider credential are synthetic.
// node probe-codex-gateway-runtime.mjs ABS_RUNTIME ABS_CODEX_EXECUTABLE [--team [--three-member-team]] [--group --group-only]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(import.meta.url);

export function createCodexProbeFixture() {
  let requestedRead = false;
  return {
    environment({ endpoint, executable, state }) {
      assert.ok(path.isAbsolute(executable));
      assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/u);
      return {
        CODEX_PATH: executable,
        CODEX_HOME: path.join(state, 'codex-source'),
        MODEL_PROVIDER: 'gateway-fixture',
        INTERNAL_MODEL_API_KEY: 'synthetic-gateway-probe-key',
        CODEX_CONFIG: JSON.stringify({
          model: 'gpt-5.4',
          model_provider: 'gateway-fixture',
          model_providers: {
            'gateway-fixture': {
              name: 'Loopback Gateway fixture',
              base_url: `${endpoint}/v1`,
              wire_api: 'responses',
              requires_openai_auth: false,
              env_key: 'INTERNAL_MODEL_API_KEY',
              supports_websockets: false,
              request_max_retries: 0,
              stream_max_retries: 0,
            },
          },
        }),
      };
    },
    async respond({ request, response, body, fixture, sequence, markToolResult, turn }) {
      assert.equal(request.url, '/v1/responses');
      assert.ok(request.headers.authorization === 'Bearer synthetic-gateway-probe-key',
        'The model request must use the explicitly prepared provider credential.');
      assert.equal(body.model, 'gpt-5.4');
      const tools = body.tools ?? [];
      const namespaces = tools.filter(tool => tool.type === 'namespace');
      assert.equal(namespaces.length, 1, 'Only the current Gateway MCP server is admitted.');
      const namespace = namespaces[0];
      assert.equal(namespace.name, 'mcp__runtime_tools');
      const allowed = turn?.expectedGatewayTools ?? (turn
        ? ['read', 'sessions_send', 'skills_read', 'task_assistants']
        : process.argv.includes('--team') ? ['read', 'sessions_send', 'skills_read'] : ['read', 'skills_read']);
      assert.deepEqual(namespace.tools.map(tool => tool.name).sort(), allowed);
      assert.ok(tools.every(tool => tool === namespace || [
        'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
      ].includes(tool.name)), 'Native and ambient tools must remain absent.');
      const results = (body.input ?? []).filter(item => item.type?.endsWith('_output'));
      if (JSON.stringify(results).includes('ordinary-host-tool-success')) markToolResult();
      const block = turn?.content?.[0];
      if (turn) assert.equal(turn.content.length, 1, 'The synthetic fixture emits one native item per response.');
      const useTool = turn ? block.type === 'tool_use' : !requestedRead;
      requestedRead = true;
      const toolName = turn && useTool ? block.name.replace(/^mcp__runtime-tools__/u, '') : 'read';
      if (useTool) assert.ok(namespace.tools.some(tool => tool.name === toolName));
      const text = turn && !useTool ? block.text : 'ordinary harness complete';
      if (!useTool) assert.equal(typeof text, 'string');
      const item = useTool ? {
        type: 'function_call', id: `item-${sequence}`, call_id: turn ? block.id : `call-${sequence}`,
        name: toolName, namespace: namespace.name,
        arguments: JSON.stringify(turn ? block.input : { path: fixture }),
        status: 'completed',
      } : {
        type: 'message', id: `item-${sequence}`, role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = value => response.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
      const id = `gateway-response-${sequence}`;
      send({ type: 'response.created', response: { id, status: 'in_progress', output: [] } });
      send({ type: 'response.output_item.added', output_index: 0,
        item: { ...item, status: 'in_progress', content: [] } });
      if (item.type === 'message') send({ type: 'response.output_text.delta', item_id: item.id,
        output_index: 0, content_index: 0, delta: text });
      send({ type: 'response.output_item.done', output_index: 0, item });
      send({ type: 'response.completed', response: { id, status: 'completed', model: body.model,
        output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
      response.end();
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  const [runtime, executable] = process.argv.slice(2);
  assert.ok(runtime && executable && path.isAbsolute(runtime) && path.isAbsolute(executable),
    'Pass locked runtime and native Codex CLI paths.');
  assert.ok(!process.argv.includes('--restore-owner') || process.argv.includes('--team'),
    'Owner restoration requires the Team fixture.');
  const { stdout } = await promisify(execFile)(process.execPath,
    [path.join(path.dirname(script), 'probe-ordinary-harness.mjs'), runtime, executable, '--codex',
      ...process.argv.slice(4)],
    { windowsHide: true, timeout: (process.argv.includes('--group-lifecycle') ? 1_200_000 : process.argv.includes('--group') ? 600_000 : 300_000) + 30_000,
      maxBuffer: 128 * 1024 });
  process.stdout.write(stdout);
}
