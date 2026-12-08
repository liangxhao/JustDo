'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { transformSync } = require('esbuild');

const repo = path.resolve(__dirname, '../../..');
const runtime = path.resolve(
  process.env.OPENCLAW_TEST_NATIVE_RUNTIME_DIR ??
    path.join(repo, 'vendor/openclaw-runtime/current'),
);
const { hostTarget, targetContract, verifyNodeRuntime } = require('../../../scripts/runtime/setup-node-runtime.cjs');
const nodeRoot = path.join(runtime, 'node-runtime');
const nodeTarget = hostTarget();
verifyNodeRuntime(nodeRoot, nodeTarget);
const nodeContract = targetContract(nodeTarget);
const electron = process.env.OPENCLAW_TEST_ELECTRON_PATH ?? path.join(nodeRoot, nodeContract.executable);
const runtimeNpmBin = path.join(nodeRoot, nodeContract.npmBin);
require('node:assert/strict').equal(fs.realpathSync(electron), fs.realpathSync(path.join(nodeRoot, nodeContract.executable)));
const dist = path.join(runtime, 'dist');
const moduleSource = (prefix, name) => {
  const exportPattern = new RegExp(`\\b${name} as ([\\w$]+)`);
  const filename = fs
    .readdirSync(dist)
    .find(
      file =>
        file.startsWith(prefix + '-') &&
        file.endsWith('.mjs') &&
        exportPattern.test(fs.readFileSync(path.join(dist, file), 'utf8')),
    );
  if (!filename) throw new Error(`Missing native ${name}`);
  const source = fs.readFileSync(path.join(dist, filename), 'utf8');
  const alias = source.match(exportPattern)?.[1];
  if (!alias) throw new Error(`Missing native export ${name}`);
  return { url: pathToFileURL(path.join(dist, filename)).href, alias, source };
};
const lifecycle = moduleSource('mcp-client-lifecycle', 'OpenClawStdioClientTransport');
if (lifecycle.source.includes('prepareJustDoWindowsMcpSpawn'))
  throw new Error('This test requires a pristine rebuild without 002');
const resolver = moduleSource('mcp-transport', 'resolveMcpTransport');
const pathBootstrap = moduleSource('path-env', 'ensureOpenClawCliOnPath');

const loadSource = (relative, imports) => {
  const code = transformSync(fs.readFileSync(path.join(repo, relative), 'utf8'), {
    loader: 'ts',
    format: 'cjs',
  }).code;
  const compiled = { exports: {} };
  new Function('require', 'module', 'exports', code)(
    name => imports[name] ?? require(name),
    compiled,
    compiled.exports,
  );
  return compiled.exports;
};
const nodeRuntime = loadSource('src/main/openclaw/runtime/launch/electronNodeRuntime.ts', {
  electron: { app: { getPath: () => root } },
  '../../../core/network/trustedCertificates': loadSource(
    'src/main/core/network/trustedCertificates.ts',
    {},
  ),
  '../../../cowork/coworkLogger': { coworkLog: () => {} },
  './bundledNodeRuntime': {
    resolveBundledNodeRuntimePaths: () => ({ executable: electron, npmBin: runtimeNpmBin }),
  },
});
const { projectMcpPackageRunner } = loadSource('src/main/openclaw/runtime/mcpPackageRunner.ts', {
  electron: { app: {} },
  './launch/electronNodeRuntime': nodeRuntime,
});
const { buildGatewayLaunchEnvironment } = loadSource(
  'src/main/openclaw/runtime/launch/gatewayLaunchArgs.ts', {},
);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-package 中文 '));
const relative = path.relative(os.tmpdir(), root);
if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
  throw new Error('Invalid fixture cleanup path');
try {
  const npm = path.join(root, 'npm');
  fs.mkdirSync(npm);
  const managedNpmrc = path.join(root, 'managed.npmrc');
  const explicitNpmrc = path.join(root, 'explicit.npmrc');
  fs.writeFileSync(managedNpmrc, '');
  fs.writeFileSync(explicitNpmrc, '');
  const server = `
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const request = JSON.parse(line);
      if (request.id === undefined) return;
      let result;
      if (request.method === 'initialize') result = {
        protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'fixture',version:'1'},
      };
      else if (request.method === 'tools/list') result = {
        tools:[{name:'ping',inputSchema:{type:'object',properties:{}}}],
      };
      else result = {content:[{type:'text',text:JSON.stringify({
        nodeMode:process.env.ELECTRON_RUN_AS_NODE,
        preload:require('node:child_process').spawn.name,
        npmrc:require('node:path').basename(process.env.NPM_CONFIG_USERCONFIG ?? ''),
        args:process.argv.slice(2),
      })}]};
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
    });`;
  const serverPath = path.join(root, 'server.cjs');
  fs.writeFileSync(serverPath, server);
  for (const name of ['npm', 'npx']) fs.writeFileSync(path.join(npm, `${name}-cli.js`), server);
  const sdkURL = pathToFileURL(
    path.join(runtime, 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js'),
  ).href;
  for (const runner of ['fixture', 'real']) {
    const npmBinDir = runner === 'fixture' ? npm : runtimeNpmBin;
    const { binDir, windowsPackageBinDir } = nodeRuntime.ensureElectronNodeShim(
      electron, npmBinDir, undefined, managedNpmrc,
    );
    const preloadPath = path.join(binDir, 'hide-child-process-windows.cjs');
    const inheritedPath = process.env.PATH ?? process.env.Path;
    const cliPath = [windowsPackageBinDir, binDir, inheritedPath].join(path.delimiter);
    const windowsRuntimePath = [windowsPackageBinDir, path.dirname(electron), binDir, inheritedPath]
      .join(path.delimiter);
    const stateDir = path.join(root, 'state');
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PATH: cliPath,
      Path: cliPath,
      NPM_CONFIG_USERCONFIG: managedNpmrc,
      OPENCLAW_STATE_DIR: stateDir,
      OPENCLAW_CONFIG_PATH: path.join(root, 'config.json'),
    };
    for (const mode of ['application', 'batch']) {
      const configs = ['npm', 'npx'].map(command => {
        const call = 'node server.cjs';
        const args =
          runner === 'fixture'
            ? []
            : command === 'npm'
              ? ['exec', '--offline', '--yes=false', '--call', call]
              : ['--offline', '--yes=false', '--call', call];
        const config = {
          command,
          args,
          cwd: root,
          env: {
            NODE_OPTIONS: '--require untrusted-fixture.cjs',
            ...(mode === 'batch' && command === 'npm'
              ? { npm_config_userconfig: explicitNpmrc }
              : {}),
          },
        };
        return {
          command,
          launch:
            mode === 'application'
              ? projectMcpPackageRunner(config, { electronPath: electron, npmBinDir, preloadPath })
              : config,
        };
      });
      if (runner === 'real' && mode === 'batch') {
        configs.push({ command: 'node', launch: { command: 'node', args: [serverPath, 'A&B%'] } });
      }
      const script = `
        ${mode === 'batch' ? `
          const { ${pathBootstrap.alias}:bootstrapPath } = await import(${JSON.stringify(pathBootstrap.url)});
          bootstrapPath();
        ` : ''}
        const { ${resolver.alias}:resolve } = await import(${JSON.stringify(resolver.url)});
        const { Client } = await import(${JSON.stringify(sdkURL)});
        for (const {command,launch} of ${JSON.stringify(configs)}) {
          const errors=[];
          const client=new Client({name:'control',version:'1'});
          client.onerror=error=>errors.push(error.message);
          // Use native config normalization too, so unsafe NODE_OPTIONS is
          // dropped before startup and the explicit trusted preload must work.
          const resolved=resolve('fixture',launch);
          if(!resolved || resolved.transportType!=='stdio')throw new Error('Missing native stdio transport');
          const transport=resolved.transport;
          let stderr='';transport.stderr?.on('data',data=>stderr+=data.toString());
          const outcome={runner:${JSON.stringify(runner)},mode:${JSON.stringify(mode)},command};
          try {
            await client.connect(transport,{timeout:20000});
            outcome.connected=true;
            outcome.tools=(await client.listTools()).tools.map(tool=>tool.name);
            outcome.call=(await client.callTool({name:'ping',arguments:{}})).content;
          } catch(error) { outcome.connected=false;outcome.error=error.message; }
          finally {
            await client.close().catch(error=>errors.push('close: '+error.message));
            await transport.close().catch(error=>errors.push('transport-close: '+error.message));
            resolved.detachStderr?.();
          }
          outcome.errors=errors;outcome.stderr=stderr;
          console.log(JSON.stringify(outcome));
        }`;
      const output = execFileSync(electron, ['--input-type=module', '-e', script], {
        env: mode === 'batch' ? buildGatewayLaunchEnvironment(env, { stateDir, windowsRuntimePath }) : env,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 50_000,
      });
      process.stdout.write(output);
    }
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
