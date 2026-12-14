'use strict';

// Capability: admit an administrator-selected local task directory for a sandboxed session.
// Target: openclaw@2026.12.10 checks explicit cwd in ingress and again against the agent workspace.
// Scope: an explicit, admitted local cwd on the ordinary filesystem preparation path.
// Safety: project placement, remote execution, native path checks and commit guards remain active.
// Remove when: the filesystem preparation path honors native admission of an explicit admin cwd.

const fs = require('node:fs');
const path = require('node:path');
const {
  assertCurrentPatchContract,
  findFilesContaining,
  findMatchingDelimiter,
  isGatewayBundlePath,
  readRuntimeTextFile,
  replaceUnique,
  writeIfChanged,
} = require('./_patch-utils.js');
const { assertTargetPaths } = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_ADMIN_SESSION_CWD_V2026_12_10';
const TARGET = 'dist/sessions-create-CJv3ncA7.mjs';
const PRISTINE = 'enforceSandboxContainment:Boolean(K&&!L),requestedExecNode:L,requestedProjectId:R,sessionCwd:K,';
const CURRENT = 'enforceSandboxContainment:Boolean(K&&!L&&!(I&&!R&&B.includes(ADMIN_SCOPE))),requestedExecNode:L,requestedProjectId:R,sessionCwd:K,';

function verifyOwner(source, file) {
  assertCurrentPatchContract(source, CONTRACT, file, !isGatewayBundlePath(file));
  const handlers = [...source.matchAll(/\bsessionCreateHandlers\s*=\s*(\{)\s*["']sessions\.create["']\s*:\s*idempotentDurableSessionCreate\d*\(/gu)];
  if (handlers.length !== 1) throw new Error(`${file}: native session creation handler changed`);
  const start = handlers[0].index + handlers[0][0].indexOf('{');
  const body = source.slice(start, findMatchingDelimiter(source, start, '{', '}', file) + 1);
  const scopes = body.match(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*Array\.isArray\(([\w$]+)\?\.connect\?\.scopes\)\s*\?\s*\[\.\.\.\2\.connect\.scopes\]\s*:\s*\[\];/u)?.[1];
  const cwd = body.match(/\b([\w$]+)\s*=\s*await prepareSessionCreateRequestedCwd\d*\(\s*\{[^}]*\brequestedCwd:\s*([\w$]+),[^}]*\bclientScopes:\s*([\w$]+),?\s*\}\s*\)/u);
  const project = body.match(/\b([\w$]+)\s*=\s*await resolveRequestedSessionProject\d*\(/u)?.[1];
  const containment = body.match(/\benforceSandboxContainment:\s*Boolean\(([\w$]+)\s*&&\s*!([\w$]+)\s*&&\s*!\(([\w$]+)\s*&&\s*!([\w$]+)\s*&&\s*([\w$]+)\.includes\(ADMIN_SCOPE\d*\)\)\),\s*requestedExecNode:\s*\2,\s*requestedProjectId:\s*\4,\s*sessionCwd:\s*\1,/u);
  const admitted = (destination, result, field) => new RegExp(
    `\\b${destination}\\s*=\\s*${result}\\.value${field}\\s*;`, 'u',
  ).test(body);
  if (!scopes || !cwd || !project || !containment || cwd[3] !== scopes || containment[5] !== scopes ||
      containment[3] !== cwd[2] || !admitted(cwd[2], cwd[1], '') ||
      !admitted(containment[4], project, '\\.projectId')) {
    throw new Error(`${file}: native cwd admission or project binding changed`);
  }
}

function processTargets(root, verify) {
  const files = findFilesContaining(root, ['sessionCreateHandlers', 'prepareSessionCreateRequestedCwd('], { includeBundle: false });
  assertTargetPaths(root, files, [TARGET], 'sessions.create cwd');
  const bundle = path.resolve(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) files.push(bundle);
  const file = files[0];
  const before = readRuntimeTextFile(file);
  if (verify || files.length > 1 || before.includes(CONTRACT)) {
    verifyOwner(before, file);
    if (files.length > 1) verifyOwner(readRuntimeTextFile(bundle), bundle);
    return [];
  }
  assertCurrentPatchContract(before, CONTRACT, file, false);
  const after = `// ${CONTRACT}\n` + replaceUnique(before, PRISTINE, CURRENT, file);
  verifyOwner(after, file);
  return writeIfChanged(file, before, after) ? [TARGET] : [];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
};
