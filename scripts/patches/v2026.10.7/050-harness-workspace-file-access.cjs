'use strict';

// Capability: admit host-only harnesses that enforce configured workspace file access.
// Target: OpenClaw 2026.10.7 rejects every unconsented host-only harness under workspaceOnly.
// Scope: the shared preparation and invocation guard and its published harness type.
// Safety: exact file and tool policy support is opt-in. Required workspace and placement rules remain enforced.
// Remove when: the native SDK accepts exact workspace file policy support at preparation and invocation.

const fs = require('node:fs');
const path = require('node:path');
const { parseExpressionAt } = require('acorn');
const { countOccurrences, readRuntimeTextFile, replaceUnique, writeIfChanged } = require('./_patch-utils.js');

const GATE = 'dist/execution-environment-vhGltHa_.mjs';
const TYPES = 'dist/config-contracts-Db6WHFol.d.ts';
const BUNDLE = 'gateway-bundle.mjs';
const OWNER = 'resolveAgentHarnessExecutionRestriction';
const CAPABILITY = 'workspaceOnlyFileAccessSupport';
const ORIGINAL = '!consented && facts.workspaceOnly';
const CURRENT = `${ORIGINAL} && (harness.${CAPABILITY} !== "exact" || harness.conversationToolPolicySupport !== "exact")`;
const FILE_ACCESS_MESSAGE = " cannot enforce this chat's workspace-only file access. Choose another runtime or ask an administrator to review the file-access policy.";
const TYPE_ANCHOR = '  conversationToolPolicySupport?: "exact";\n';
const TYPE_CAPABILITY = '  /** Certifies configured workspace file access through the exact host tool policy. */\n' +
  `  ${CAPABILITY}?: "exact";\n`;

function editGate(source, file) {
  const signature = `function ${OWNER}(harness, facts) {`;
  if (countOccurrences(source, `function ${OWNER}(`) !== 1 || !source.includes(signature)) {
    throw new Error(`${file}: native harness execution guard changed`);
  }
  const owner = parseExpressionAt(source, source.indexOf(signature), { ecmaVersion: 'latest' });
  const restriction = owner.body.body.flatMap(node => node.declarations ?? [])
    .find(node => node.id.name === 'restriction')?.init;
  const rows = restriction?.type === 'CallExpression' &&
    restriction.callee.type === 'MemberExpression' && restriction.callee.property.name === 'find'
    ? restriction.callee.object.elements : undefined;
  const hardBoundary = rows?.[2];
  const fileAccess = rows?.[3];
  if (hardBoundary?.type !== 'ArrayExpression' ||
      source.slice(hardBoundary.elements[0].start, hardBoundary.elements[0].end) !== 'facts.workspaceRequired' ||
      fileAccess?.type !== 'ArrayExpression' || fileAccess.elements[1]?.value !== 'workspace-only' ||
      fileAccess.elements[2]?.value !== FILE_ACCESS_MESSAGE) {
    throw new Error(`${file}: native workspace guard structure changed`);
  }
  const condition = fileAccess.elements[0];
  const text = source.slice(condition.start, condition.end);
  const present = countOccurrences(source.slice(owner.start, owner.end), CAPABILITY);
  if (text === CURRENT && present === 1) return source;
  if (text !== ORIGINAL || present !== 0) {
    throw new Error(`${file}: partial workspace file access capability; rebuild the pristine runtime`);
  }
  return source.slice(0, condition.start) + CURRENT + source.slice(condition.end);
}

function editTypes(source) {
  if (countOccurrences(source, TYPE_ANCHOR) !== 1) throw new Error('Native harness SDK declaration changed');
  const present = countOccurrences(source, CAPABILITY);
  if (present === 1 && source.includes(TYPE_ANCHOR + TYPE_CAPABILITY)) return source;
  if (present !== 0) throw new Error('Partial workspace file access SDK declaration');
  return replaceUnique(source, TYPE_ANCHOR, TYPE_ANCHOR + TYPE_CAPABILITY, TYPES);
}

function processTargets(root, verify) {
  const gatePath = path.join(root, GATE);
  const typesPath = path.join(root, TYPES);
  const gate = readRuntimeTextFile(gatePath);
  const types = readRuntimeTextFile(typesPath);
  const nextGate = editGate(gate, GATE);
  const nextTypes = editTypes(types);
  const patched = gate === nextGate;
  if (patched !== (types === nextTypes)) throw new Error('Partial workspace file access patch');

  const bundlePath = path.join(root, BUNDLE);
  if (fs.existsSync(bundlePath)) {
    const bundle = readRuntimeTextFile(bundlePath);
    if (!patched || editGate(bundle, BUNDLE) !== bundle) {
      throw new Error('Workspace file access patch is missing from the source or Gateway bundle; rebuild the pristine runtime');
    }
  }
  if (patched) return [];
  if (verify) throw new Error('Exact workspace file access capability is missing');

  writeIfChanged(gatePath, gate, nextGate);
  writeIfChanged(typesPath, types, nextTypes);
  return [GATE, TYPES];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
