'use strict';

// Capability: preserve display history across context-clearing resets for JustDo sessions.
// Target: openclaw@2026.12.6 SQLite transcript history/reset-window projection.
// Scope: canonical agent:*:justdo:* session keys; model context still honors every reset.
// Safety: ordinary OpenClaw sessions retain native reset visibility semantics.
// Remove when: upstream supports a reset boundary that clears model context without hiding display history.

const fs = require('fs');
const path = require('path');
const {
  countOccurrences,
  findFilesContaining,
  findMatchingDelimiter,
  isGatewayBundlePath,
  writeIfChanged,
} = require('./_patch-utils.js');
const { assertTargetPaths } = require('./prepared-read-patch-shapes.js');

const MARKERS = {
  history: 'RUNTIME_RESET_DISPLAY_HISTORY_V2026_12_6',
  window: 'RUNTIME_RESET_DISPLAY_WINDOW_V2026_12_6',
};
const JUSTDO_SESSION_KEY_PATTERN_SOURCE = '^agent:[^:]+:justdo:';

function bundleTargets(runtimeDir, name) {
  const bundle = path.join(runtimeDir, 'gateway-bundle.mjs');
  return fs.existsSync(bundle) && fs.readFileSync(bundle, 'utf8').includes('function ' + name + '(')
    ? ['gateway-bundle.mjs'] : [];
}

function findNamedFunctionRange(content, functionName, filePath) {
  const signature = `function ${functionName}(`;
  const signatureIndex = content.indexOf(signature);
  if (signatureIndex < 0 || content.indexOf(signature, signatureIndex + signature.length) >= 0) {
    throw new Error(`${filePath}: ${functionName} target is missing or ambiguous`);
  }
  const parametersStart = signatureIndex + signature.length - 1;
  const parametersEnd = findMatchingDelimiter(
    content,
    parametersStart,
    '(',
    ')',
    `${filePath}: ${functionName} parameters`,
  );
  const parameters = content.slice(parametersStart + 1, parametersEnd).split(',');
  const firstParameter = parameters[0]?.trim();
  if (!firstParameter || !/^[A-Za-z_$][\w$]*$/u.test(firstParameter)) {
    throw new Error(`${filePath}: ${functionName} projection parameter is unsupported`);
  }
  let bodyStart = parametersEnd + 1;
  while (/\s/u.test(content[bodyStart] ?? '')) bodyStart += 1;
  const bodyEnd = findMatchingDelimiter(
    content,
    bodyStart,
    '{',
    '}',
    `${filePath}: ${functionName} body`,
  );
  return {
    firstParameter,
    bodyStart,
    bodyEnd,
    body: content.slice(bodyStart + 1, bodyEnd),
  };
}

function markerSuffix(filePath, marker) {
  return isGatewayBundlePath(filePath) ? '' : `/*${marker}*/`;
}

function transformHistoryProjection(content, filePath) {
  const range = findNamedFunctionRange(content, 'buildVisibleHistoryProjection', filePath);
  const markerCount = countOccurrences(range.body, MARKERS.history);
  const capabilityCount = countOccurrences(range.body, '/^agent:[^:]+:justdo:/u.test(');
  if (capabilityCount === 1) {
    const expectedMarkers = isGatewayBundlePath(filePath) ? 0 : 1;
    if (markerCount === expectedMarkers) return content;
    throw new Error(`${filePath}: historical or partial reset display-history patch detected`);
  }
  if (capabilityCount > 0 || markerCount > 0 || range.body.includes('JUSTDO_RESET_DISPLAY')) {
    throw new Error(`${filePath}: historical or partial reset display-history patch detected`);
  }
  const bundledReader = /(?:^|[\\/])shared-worker-host-session-accessor\.sqlite-history-query-C29gzcNP\.mjs$/u.test(filePath);
  if (bundledReader && !content.includes('c as F,d as I,f as L,i as R,m as z,n as B,r as V,s as H,u as U}from"./shared-worker-host-session-accessor.sqlite-reset-window-vyST8ZJJ.mjs"')) {
    throw new Error(`${filePath}: native reset-window binding changed`);
  }
  const resolver = bundledReader ? 'U' : 'resolveTranscriptBoundaryWindow';
  const originalPattern = new RegExp(`${resolver}\\((\\w+)\\)\\?\\.boundarySeq\\s*\\?\\?\\s*null`, 'gu');
  const matches = [...range.body.matchAll(originalPattern)];
  if (matches.length !== 1) {
    throw new Error(
      `${filePath}: reset history boundary target count is ${matches.length}, expected 1`,
    );
  }
  const updatedBody = range.body.replace(
    originalPattern,
    (_match, projection) =>
      `(/^agent:[^:]+:justdo:/u.test(${projection}.resolved.sessionKey ?? '') ? null : ${resolver}(${projection})?.boundarySeq ?? null)` +
      markerSuffix(filePath, MARKERS.history),
  );
  return `${content.slice(0, range.bodyStart + 1)}${updatedBody}${content.slice(range.bodyEnd)}`;
}

function transformResetWindow(content, filePath) {
  const range = findNamedFunctionRange(content, 'readLatestActiveBoundaryMetadata', filePath);
  const markerCount = countOccurrences(range.body, MARKERS.window);
  const capabilityCount = countOccurrences(range.body, '/^agent:[^:]+:justdo:/u.test(');
  if (capabilityCount === 1) {
    const expectedMarkers = isGatewayBundlePath(filePath) ? 0 : 1;
    if (markerCount === expectedMarkers) return content;
    throw new Error(`${filePath}: historical or partial reset display-window patch detected`);
  }
  if (capabilityCount > 0 || markerCount > 0 || range.body.includes('JUSTDO_RESET_DISPLAY')) {
    throw new Error(`${filePath}: historical or partial reset display-window patch detected`);
  }
  const originalPattern =
    /if\s*\(\s*([A-Za-z_$][\w$]*)\s*!==\s*(?:"context"|'context'|\x60context\x60)\s*\)\s*return\s+([A-Za-z_$][\w$]*)\s*;?/gu;
  const matches = [...range.body.matchAll(originalPattern)];
  if (matches.length !== 1) {
    throw new Error(
      `${filePath}: reset display-window target count is ${matches.length}, expected 1`,
    );
  }
  const updatedBody = range.body.replace(
    originalPattern,
    (_match, scopeName, resetName) =>
      `if (${scopeName} !== "context") return ${scopeName} === "history" && /^agent:[^:]+:justdo:/u.test(` +
      `${range.firstParameter}.resolved.sessionKey ?? '') ? undefined : ${resetName};` +
      markerSuffix(filePath, MARKERS.window),
  );
  return `${content.slice(0, range.bodyStart + 1)}${updatedBody}${content.slice(range.bodyEnd)}`;
}

function historyTargets(runtimeDir) {
  const files = findFilesContaining(runtimeDir, 'function buildVisibleHistoryProjection(');
  assertTargetPaths(runtimeDir, files, [
    'dist/session-accessor.sqlite-history-query-BJQQJJEb.mjs',
    'dist/infra/shared-worker-host-session-accessor.sqlite-history-query-C29gzcNP.mjs',
    ...bundleTargets(runtimeDir, 'buildVisibleHistoryProjection'),
  ], 'reset display history');
  return files;
}

function windowTargets(runtimeDir) {
  const files = findFilesContaining(runtimeDir, [
    'function readLatestActiveBoundaryMetadata(',
    'function readLatestActiveBoundaryMetadataByType(',
  ]);
  assertTargetPaths(runtimeDir, files, [
    'dist/session-accessor.sqlite-reset-window-DKEWcL_K.mjs',
    'dist/infra/shared-worker-host-session-accessor.sqlite-reset-window-vyST8ZJJ.mjs',
    ...bundleTargets(runtimeDir, 'readLatestActiveBoundaryMetadata'),
  ], 'reset display window');
  return files;
}

function transformFile(content, filePath) {
  let updated = content;
  if (content.includes('function buildVisibleHistoryProjection(')) {
    updated = transformHistoryProjection(updated, filePath);
  }
  if (content.includes('function readLatestActiveBoundaryMetadata(')) {
    updated = transformResetWindow(updated, filePath);
  }
  return updated;
}

function applyPatch(runtimeDir) {
  const historyFiles = historyTargets(runtimeDir);
  const windowFiles = windowTargets(runtimeDir);
  const files = [...new Set([...historyFiles, ...windowFiles])];
  const states = [];
  const plans = files.map(filePath => {
    const original = fs.readFileSync(filePath, 'utf8');
    if (historyFiles.includes(filePath))
      states.push(transformHistoryProjection(original, filePath) === original);
    if (windowFiles.includes(filePath))
      states.push(transformResetWindow(original, filePath) === original);
    const updated = transformFile(original, filePath);
    return { filePath, original, updated };
  });
  if (states.some(Boolean) && !states.every(Boolean))
    throw new Error('Mixed pristine and patched reset display-history targets');
  return plans.filter(plan => writeIfChanged(plan.filePath, plan.original, plan.updated))
    .map(plan => path.relative(runtimeDir, plan.filePath));
}

function verifyPatch(runtimeDir) {
  const historyFiles = historyTargets(runtimeDir);
  const windowFiles = windowTargets(runtimeDir);
  for (const filePath of new Set([...historyFiles, ...windowFiles])) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (transformFile(content, filePath) !== content) {
      throw new Error(`${filePath}: reset display-history patch is missing`);
    }
  }
}

module.exports = {
  applyPatch,
  verifyPatch,
  __testing: {
    JUSTDO_SESSION_KEY_PATTERN_SOURCE,
    MARKERS,
    transformFile,
    transformHistoryProjection,
    transformResetWindow,
  },
};
