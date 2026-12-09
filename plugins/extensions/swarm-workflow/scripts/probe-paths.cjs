'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

if (!process.env.APP_PLUGIN_HOST_ROOT?.trim())
  throw new Error('Set APP_PLUGIN_HOST_ROOT to the host repository for this explicit integration probe.');
const hostRoot = fs.realpathSync(path.resolve(process.env.APP_PLUGIN_HOST_ROOT));
if (!fs.statSync(path.join(hostRoot, 'package.json')).isFile())
  throw new Error('APP_PLUGIN_HOST_ROOT must identify the host repository.');
const pluginRoot = fs.realpathSync(path.resolve(__dirname, '..'));
const hostRequire = createRequire(path.join(hostRoot, 'package.json'));

function stageRuntimeServices(runtimeRoot, extensionsDir) {
  const source = path.join(runtimeRoot, 'dist', 'extensions', 'runtime-services');
  if (!fs.existsSync(path.join(source, 'openclaw.plugin.json')))
    throw new Error('The prepared runtime must include the Runtime Services extension.');
  fs.cpSync(source, path.join(extensionsDir, 'runtime-services'), { recursive: true });
}

async function waitForGatewayStartup(port, child) {
  const url = `http://127.0.0.1:${port}/startupz`;
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error('The isolated Gateway exited before startup.');
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) }).catch(() => undefined);
    if (response?.ok) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('The isolated Gateway did not finish startup.');
}

module.exports = { hostRoot, pluginRoot, hostRequire, stageRuntimeServices, waitForGatewayStartup };
