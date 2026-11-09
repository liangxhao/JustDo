// New ordinary-agent harness only. The existing ACP delegation wrapper does not use this shim.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const policySource = fileURLToPath(new URL('../src/harness/claude-policy.js', import.meta.url));
const { assertClaudeHarnessAdapter, enforceClaudeHarnessSessionPolicy } = await import(
  pathToFileURL(existsSync(policySource) ? policySource : policySource.replace(/\.js$/, '.ts')).href
);
const adapterRoot = process.argv[2];
const separator = process.argv.indexOf('--', 3);
if (!adapterRoot || !path.isAbsolute(adapterRoot))
  throw new Error('Claude harness requires its locked adapter directory.');
assertClaudeHarnessAdapter(
  JSON.parse(readFileSync(path.join(adapterRoot, 'package.json'), 'utf8')),
);
const command = separator < 0 ? process.execPath : process.argv[separator + 1];
const args =
  separator < 0 ? [path.join(adapterRoot, 'dist/index.js')] : process.argv.slice(separator + 2);
if (!command || !path.isAbsolute(command))
  throw new Error('Claude harness requires a managed absolute adapter command.');
const server = JSON.parse(process.env.AGENT_RUNTIME_MCP_SERVER ?? 'null');
const catalogOnly = process.env.AGENT_RUNTIME_CLAUDE_CATALOG_ONLY === '1';
const nativeModels = process.env.CLAUDE_MODEL_CONFIG
  ? JSON.parse(process.env.CLAUDE_MODEL_CONFIG)
  : undefined;
if (!server || server.name !== 'runtime-tools')
  throw new Error('Claude harness requires its exact run tool bridge.');
const child = spawn(command, args, {
  stdio: ['pipe', 'pipe', 'pipe'],
  shell: false,
  windowsHide: true,
});
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const output = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
const allowed = new Set([
  'initialize',
  'authenticate',
  'session/new',
  'session/load',
  'session/resume',
  'session/prompt',
  'session/cancel',
  'session/set_model',
  'session/set_mode',
  'session/set_config_option',
]);
input.on('line', line => {
  let request;
  try {
    request = JSON.parse(line);
    if (!request || typeof request !== 'object' || Array.isArray(request))
      throw new Error('Invalid Claude protocol envelope.');
    if (request.method) {
      if (!allowed.has(request.method)) throw new Error('Unsupported Claude harness operation.');
      if (catalogOnly && request.method === 'session/prompt')
        throw new Error('Claude catalog discovery has no prompt authority.');
      if (['session/new', 'session/load', 'session/resume'].includes(request.method)) {
        request.params = enforceClaudeHarnessSessionPolicy(
          request.method,
          request.params,
          server,
          nativeModels,
        );
      }
      if (request.method === 'initialize') {
        const params = request.params;
        if (
          !params ||
          Object.keys(params).some(
            key => !['protocolVersion', 'clientCapabilities', 'clientInfo'].includes(key),
          )
        )
          throw new Error('Unsupported Claude initialization metadata.');
        // No native fs/terminal or experimental checkpoint/file-audit channel
        // may become an alternate tool path beside this run's MCP surface.
        request.params = {
          ...params,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            // The locked adapter can report a concrete equivalent for its
            // current default. Negotiate this only on the prompt-free peer.
            ...(catalogOnly ? {
              _meta: { jetbrains: { air: { version: 1, capabilities: ['recommendedValue'] } } },
            } : {}),
          },
        };
      }
      if (
        request.method === 'session/prompt' &&
        request.params?._meta !== undefined &&
        (!request.params._meta ||
          typeof request.params._meta !== 'object' ||
          Array.isArray(request.params._meta) ||
          Object.keys(request.params._meta).length !== 0)
      )
        throw new Error('Claude prompt metadata cannot alter native policy.');
      if (request.method === 'session/set_mode' && request.params?.modeId !== 'default')
        throw new Error('Claude harness does not expose native permission-mode switching.');
      if (
        request.method === 'session/set_config_option' &&
        !['model', 'thought_level', 'reasoning_effort'].includes(request.params?.configId)
      )
        throw new Error('Unsupported Claude harness configuration change.');
    }
    child.stdin.write(`${JSON.stringify(request)}\n`);
  } catch {
    if (request?.id !== undefined)
      send({
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32602,
          message: 'The Claude harness request conflicts with its enforced policy.',
        },
      });
    else process.stderr.write('[AcpHarnessShim] Rejected an invalid protocol request.\n');
  }
});
output.on('line', line => {
  try {
    const message = JSON.parse(line);
    if (
      !message ||
      typeof message !== 'object' ||
      Array.isArray(message) ||
      (typeof message.method === 'string' && Object.hasOwn(message, 'id'))
    )
      throw new Error('Native client tools are disabled.');
    send(message);
  } catch {
    process.stderr.write('[AcpHarnessShim] The adapter emitted invalid protocol output.\n');
    child.kill();
  }
});
let diagnosticReported = false;
child.stderr.on('data', () => {
  // Adapter diagnostics may contain raw native settings or credentials.
  if (!diagnosticReported)
    process.stderr.write('[AcpHarnessShim] The adapter emitted diagnostics.\n');
  diagnosticReported = true;
});
input.on('close', () => child.stdin.end());
child.on('error', () => {
  process.stderr.write('[AcpHarnessShim] The managed adapter could not start.\n');
  process.exitCode = 1;
  input.close();
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
  input.close();
});
process.on('SIGTERM', () => {
  child.kill('SIGTERM');
  input.close();
});
