'use strict';

// Capability: discover extension MCP servers in the native CLI list, show and status commands.
// Target: openclaw@2026.12.10 limits list, show and status to explicit mcp.servers.
// Scope: list, show and status in the pinned CLI module and its bundled copy.
// Safety: use metadata discovery, preserve explicit overrides and use native JSON redaction.
// Remove when: native list, show and status discover extensions and preserve explicit overrides and disabled entries.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readRuntimeTextFile, replaceUnique, writeIfChanged } = require('./_patch-utils.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');

const TARGET = 'dist/mcp-cli-DzqbQq4a.mjs';
const PRISTINE_SHA256 = 'ace5bd5fde06e4f29b96b6c8c242e0c6f1b215be225b79f0cf626c8c98c18e1d';
const IMPORTS = 'import{n as resolvePluginControlPlaneWorkspace}from"./control-plane-workspace-CHLtYWj0.mjs";' +
  'import{i as loadEnabledBundleMcpConfig}from"./bundle-mcp-BrOcmNT3.mjs";' +
  'import{i as normalizeMcpToolFilter}from"./mcp-tool-filter-BRX4KsHL.mjs";\n';
const ORIGINAL_NOTE = 'const OPENCLAW_MCP_REGISTRY_SCOPE_NOTE=`Note: this command only shows OpenClaw-managed mcp.servers entries and does not include mcporter servers from config/mcporter.json.`;';
const ORIGINAL_LIST = [
  't.command(`list`).description(`List OpenClaw-managed MCP servers from mcp.servers`).option(`--json`,`Print JSON`)',
  '.action(async e=>{const t=await loadMcpConfig(e);if(e.json){defaultRuntime.writeJson(redactMcpServersForDisplay(t.mcpServers));return}',
  'const n=Object.entries(t.mcpServers).toSorted(([e],[t])=>e.localeCompare(t));if(n.length===0){',
  'defaultRuntime.log(terminalText`No OpenClaw-managed MCP servers configured in ${t.path}. Add one with ${formatCliCommand(`openclaw mcp set <name> \'{"command":"uvx","args":["context7-mcp"]}\'`)}.`);',
  'defaultRuntime.log(OPENCLAW_MCP_REGISTRY_SCOPE_NOTE);return}defaultRuntime.log(terminalText`OpenClaw-managed MCP servers (${t.path}):`);',
  'for(const[e,t]of n){const n=await countConnectedMcpPrincipals(e,t);const r=n===void 0?``:` (${n} connected principal${n===1?``:`s`})`;defaultRuntime.log(terminalText`- ${e}${r}`)}',
  'defaultRuntime.log(``);defaultRuntime.log(OPENCLAW_MCP_REGISTRY_SCOPE_NOTE)})',
].join('');
const ORIGINAL_SHOW = [
  't.command(`show`).description(`Show one OpenClaw-managed MCP server or the full mcp.servers config`)',
  '.argument(`[name]`,`MCP server name`).option(`--json`,`Print JSON`)',
  '.action(async(e,t)=>{const n=await loadMcpConfig(t);const r=redactMcpServersForDisplay(selectMcpServers(n,e,t));',
  'if(!t.json)defaultRuntime.log(e?terminalText`OpenClaw-managed MCP server "${e}" (${n.path}):`:',
  'terminalText`OpenClaw-managed MCP servers (${n.path}):`);defaultRuntime.writeJson(e?r[e]:r)})',
].join('');

const LIST_ROUTE = 't.command(`list`).description("List configured MCP servers and active extension declarations")' +
  '.option(`--json`,`Print JSON`).action(listMcpCliServers)';
const SHOW_ROUTE = 't.command(`show`).description("Show one MCP server or all configured and active extension servers")' +
  '.argument(`[name]`,`MCP server name`).option(`--json`,`Print JSON`).action(showMcpCliServer)';
const STATUS_OPTIONS = '.option(`-v, --verbose`,`Show transport, auth, timeout, and filter details`,false)' +
  '.option(`--json`,`Print JSON`).action(async e=>{const t=await loadMcpConfig(e);';
const STATUS_EDITS = [
  [
    'async function countConnectedMcpPrincipals(e,t){const n=resolveMcpTransportConfig(e,t);',
    'async function countConnectedMcpPrincipals(e,t,n=resolveMcpTransportConfig(e,t)){',
  ],
  [
    'async function buildMcpStatusEntries(e){const t=Object.entries(e).toSorted(([e],[t])=>e.localeCompare(t));' +
      'return Promise.all(t.map(async([e,t])=>{const n=resolveMcpTransportConfig(e,t);',
    'async function buildMcpStatusEntries(e,configuredServers){const t=Object.entries(e).toSorted(([e],[t])=>e.localeCompare(t));' +
      'return Promise.all(t.map(async([e,t])=>{const configured=Object.hasOwn(configuredServers,e);' +
      'const n=resolveMcpTransportConfig(e,t,{logWarnings:configured});',
  ],
  // Extension declarations accept open-ended records. Only project fields understood by native status.
  [
    'toolFilter:t.toolFilter,codex:t.codex};if(t.auth)i.auth=t.auth;',
    'toolFilter:configured?t.toolFilter:normalizeMcpToolFilter(t.toolFilter),codex:configured?t.codex:void 0};' +
      'if(configured?t.auth:t.auth===`oauth`)i.auth=t.auth;',
  ],
  [
    'else i.connectedPrincipals=await countConnectedMcpPrincipals(e,t);',
    'else i.connectedPrincipals=await countConnectedMcpPrincipals(e,t,n);',
  ],
  [
    't.command(`status`).description(`Show configured MCP server transport status without connecting`)' + STATUS_OPTIONS +
      'const n=await buildMcpStatusEntries(t.mcpServers);',
    't.command(`status`).description(`Show configured and extension MCP server transport status without connecting`)' + STATUS_OPTIONS +
      'const n=await buildMcpStatusEntries(resolveMcpCliInventory(t).servers,t.mcpServers);',
  ],
];
const HANDLERS = `
function resolveMcpCliInventory(loaded) {
  const config = loaded.runtimeConfig ?? loaded.config;
  const workspace = resolvePluginControlPlaneWorkspace({ config });
  const extensions = loadEnabledBundleMcpConfig({ cfg: config, workspaceDir: workspace.workspaceDir });
  if (workspace.diagnostic) {
    defaultRuntime.error(terminalText\`Warning: \${workspace.diagnostic.message}\`);
  }
  const incomplete = new Set(extensions.diagnostics.map(({ pluginId }) => pluginId));
  for (const pluginId of incomplete) {
    defaultRuntime.error(terminalText\`Warning: MCP declarations from extension "\${pluginId}" could not be read completely.\`);
  }
  return {
    servers: { ...extensions.config.mcpServers, ...loaded.mcpServers },
    pluginIdsByServer: extensions.pluginIdsByServer,
  };
}

async function listMcpCliServers(options) {
  const loaded = await loadMcpConfig(options);
  const { servers, pluginIdsByServer } = resolveMcpCliInventory(loaded);
  if (options.json) {
    defaultRuntime.writeJson(redactMcpServersForDisplay(servers));
    return;
  }
  const entries = Object.entries(servers).toSorted(([left], [right]) => left.localeCompare(right));
  if (!entries.length) {
    defaultRuntime.log(terminalText\`No MCP servers found in this scope (\${loaded.path}).\`);
    return;
  }
  defaultRuntime.log(terminalText\`MCP servers (\${loaded.path}):\`);
  for (const [name, server] of entries) {
    const configured = Object.hasOwn(loaded.mcpServers, name);
    const pluginId = configured ? undefined : pluginIdsByServer[name];
    const owner = pluginId ? \` (extension: \${pluginId})\` : '';
    const enabled = server.enabled === false ? ' (disabled)' : '';
    const count = configured ? await countConnectedMcpPrincipals(name, server) : undefined;
    const connected = count === undefined ? '' : \` (\${count} connected principal\${count === 1 ? '' : 's'})\`;
    defaultRuntime.log(terminalText\`- \${name}\${owner}\${enabled}\${connected}\`);
  }
}

async function showMcpCliServer(name, options) {
  const loaded = await loadMcpConfig(options);
  const servers = name && Object.hasOwn(loaded.mcpServers, name)
    ? loaded.mcpServers
    : resolveMcpCliInventory(loaded).servers;
  if (name && !Object.hasOwn(servers, name)) failUnknownMcpServer(name, loaded.path, options);
  const shown = redactMcpServersForDisplay(name ? { [name]: servers[name] } : servers);
  if (!options.json) {
    defaultRuntime.log(name
      ? terminalText\`OpenClaw-managed MCP server "\${name}" (\${loaded.path}):\`
      : terminalText\`OpenClaw-managed MCP servers (\${loaded.path}):\`);
  }
  defaultRuntime.writeJson(name ? shown[name] : shown);
}
`;
const EDITS = [[ORIGINAL_NOTE, HANDLERS], [ORIGINAL_LIST, LIST_ROUTE], [ORIGINAL_SHOW, SHOW_ROUTE], ...STATUS_EDITS];

function pristineSource(source) {
  return createHash('sha256').update(source).digest('hex') === PRISTINE_SHA256;
}

function transform(source) {
  if (pristineSource(source)) {
    return IMPORTS + EDITS.reduce((text, [original, patched]) => replaceUnique(text, original, patched, TARGET), source);
  }
  if (!source.startsWith(IMPORTS) || !source.includes(HANDLERS))
    throw new Error(`${TARGET}: unexpected MCP inventory source; rebuild from the locked package`);
  const restored = EDITS.reduce((text, [original, patched]) => replaceUnique(text, patched, original, TARGET), source.slice(IMPORTS.length));
  if (!pristineSource(restored)) {
    throw new Error(`${TARGET}: partial or changed MCP inventory patch`);
  }
  return source;
}

function processTargets(root, verify) {
  const file = path.join(root, TARGET);
  const source = readRuntimeTextFile(file);
  const next = transform(source);
  const bundlePath = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundlePath);
  if ((verify || bundled) && next !== source) throw new Error('Missing MCP inventory extension discovery patch');
  if (bundled) {
    const bundle = readRuntimeTextFile(bundlePath);
    const list = /\.command\(`list`\)\.description\(["`]List configured MCP servers and active extension declarations["`]\)\.option\(`--json`,\s*`Print JSON`\)\.action\(listMcpCliServers\)/gu;
    const show = /\.command\(`show`\)\.description\(["`]Show one MCP server or all configured and active extension servers["`]\)\.argument\(`\[name\]`,\s*`MCP server name`\)\.option\(`--json`,\s*`Print JSON`\)\.action\(showMcpCliServer\)/gu;
    const status = /\.command\(`status`\)\.description\(`Show configured and extension MCP server transport status without connecting`\)\.option\(`-v, --verbose`,\s*`Show transport, auth, timeout, and filter details`,\s*false\)\.option\(`--json`,\s*`Print JSON`\)\.action\(async\s*\((\w+)\)\s*=>\s*\{\s*const (\w+) = await loadMcpConfig\(\1\);\s*const \w+ = await buildMcpStatusEntries\(resolveMcpCliInventory\(\2\)\.servers,\s*\2\.mcpServers\);/gu;
    for (const [name, route] of [['list', list], ['show', show], ['status', status]]) {
      if ([...bundle.matchAll(route)].length !== 1) throw new Error(`Missing bundled MCP ${name} action`);
    }
    for (const owner of [
      'resolveMcpCliInventory', 'listMcpCliServers', 'showMcpCliServer',
      'buildMcpStatusEntries', 'countConnectedMcpPrincipals',
    ]) {
      verifyBundledOwner(source, bundle, owner);
    }
  }
  return !verify && writeIfChanged(file, source, next) ? [TARGET] : [];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
