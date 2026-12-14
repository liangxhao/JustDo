'use strict';

// Capability: admit a new subagent model check without borrowing the parent turn's plugin inventory.
// Target: pinned openclaw@2026.12.10 inherits the parent inventory during sessions_spawn model verification.
// Scope: the read-only model preflight for native subagents, in the source chunk and Gateway bundle.
// Safety: reuse native generation isolation and keep the exact config, target, caller and parent model lease.
// Remove when: native sessions_spawn verifies a new child's model from a committed inventory after parent inventory retirement.

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const {
  assertCurrentPatchContract,
  countOccurrences,
  findFilesContaining,
  findMatchingDelimiter,
  isGatewayBundlePath,
  readRuntimeTextFile,
  replaceUnique,
  writeIfChanged,
} = require('./_patch-utils.js');
const { assertTargetPaths, collect, functionRange, one, parse, same } = require('./prepared-read-patch-shapes.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');

const CONTRACT = 'RUNTIME_SUBAGENT_MODEL_INVENTORY_V2026_12_10';
const TARGET = 'dist/subagent-spawn-plan-6rbx1Nw-.mjs';
const OWNER = 'resolveSubagentModelAndThinkingPlan';
const SCOPE = 'runOutsidePluginRuntimeGenerationScope';
const MODEL_IMPORT =
  'import{t as prepareModelChoice}from"./model-runtime-choice-Bw78XyUx.mjs";';
const SCOPE_IMPORT = `import { t as ${SCOPE} } from "./generation-scope-CGxxf71x.mjs";`;
const CALL =
  'prepareModelChoice({ cfg: e.cfg, agentId: e.targetAgentId, ' +
  'workspaceDir: e.workspaceDir, raw: t, ' +
  'source: o === `user` ? `override` : `automatic`, ' +
  '...n ? { resolvedRef: n } : {}, ' +
  '...o === `auto` ? { fallbacks: modelFallbackOverrideFromAvailability(' +
  'resolveModelFallbackAvailability({ cfg: e.cfg, agentId: e.targetAgentId, ' +
  'hasSessionModelOverride: true, modelOverrideSource: `auto`, subagentSpawnLineage: true })) } : {} })';
const MARKER = `/*${CONTRACT}*/`;

function verifyBundledScope(source, file) {
  const scope = functionRange(source, SCOPE).text;
  const binding = /^function \w+\((\w+)\)\s*\{\s*return ([^;]+);\s*\}$/u.exec(scope);
  if (
    !binding ||
    !same(
      binding[2],
      'runOutsidePluginRuntimeGenerationRegistryScope(() => ' +
        'runOutsidePluginMetadataSnapshotScope(() => ' +
        `runOutsidePluginRuntimeRegistryScope(${binding[1]})))`,
    )
  ) {
    throw new Error(`${file}: native plugin generation isolation changed`);
  }
  const initializer = one(
    [
      ...source.matchAll(
        /\bvar init_subagent_spawn_plan_6rbx1Nw = __esm\(\{\s*"[^"]*dist\/subagent-spawn-plan-6rbx1Nw-\.mjs"\(\)\s*\{/gu,
      ),
    ],
    'subagent model bundle initializer',
  );
  const start = initializer.index + initializer[0].length - 1;
  const end = findMatchingDelimiter(source, start, '{', '}', 'subagent model bundle initializer');
  const generationInitializer = one(
    [...source.matchAll(
      /\bvar (init_generation_scope_CGxxf71x) = __esm\(\{\s*"[^"]*dist\/generation-scope-CGxxf71x\.mjs"\(\)\s*\{/gu,
    )],
    'native plugin generation initializer',
  );
  if (countOccurrences(source.slice(start, end), generationInitializer[1] + '();') !== 1) {
    throw new Error(`${file}: subagent model bundle is missing its plugin generation initializer`);
  }
}

function transform(source, file = TARGET) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const bundle = isGatewayBundlePath(file);
  if (bundle) {
    verifyBundledScope(source, file);
  } else if (countOccurrences(source, MODEL_IMPORT) !== 1) {
    throw new Error(`${file}: native model verification import changed`);
  }

  const owner = functionRange(source, OWNER);
  const ast = parse('async ' + owner.text);
  const assignment = one(collect(ast, node => ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(node.left) && node.left.text === 's' && ts.isAwaitExpression(node.right)), OWNER);
  const end = owner.start + assignment.right.expression.end - 'async '.length;
  const expression = ast.text.slice(assignment.right.getStart(ast) + 'await'.length, assignment.right.expression.end).trimStart();
  const marked = expression.startsWith(MARKER);
  const markerCount = countOccurrences(source, CONTRACT);
  const scopeImports = countOccurrences(source, SCOPE_IMPORT);
  const current = same(
    marked ? expression.slice(MARKER.length).trimStart() : expression,
    `${SCOPE}(() => ${CALL})`,
  );
  if (current && markerCount === Number(marked) && (bundle || (marked && scopeImports === 1))) {
    return source;
  }
  if (bundle || markerCount !== 0 || scopeImports !== 0 || !same(expression, CALL)) {
    throw new Error(
      `${file}: partial or changed subagent model verification; rebuild pristine runtime`,
    );
  }

  const start = end - expression.length;
  const updated =
    source.slice(0, start) +
    `${MARKER} ${SCOPE}(() => ${expression})` +
    source.slice(start + expression.length);
  return replaceUnique(
    updated,
    MODEL_IMPORT,
    `${MODEL_IMPORT}${source.includes('\r\n') ? '\r\n' : '\n'}${SCOPE_IMPORT}`,
    'subagent model import',
  );
}

function processTargets(root, verify) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle);
  const files = findFilesContaining(root, `function ${OWNER}(`);
  assertTargetPaths(root, files, [TARGET, ...(bundled ? ['gateway-bundle.mjs'] : [])], 'subagent model verification');
  const file = path.join(root, TARGET);
  const source = readRuntimeTextFile(file);
  const next = transform(source, file);
  if ((verify || bundled) && source !== next)
    throw new Error('Subagent model verification must acquire its own plugin inventory');
  if (bundled) {
    const output = readRuntimeTextFile(bundle);
    assertCurrentPatchContract(output, CONTRACT, bundle, false);
    if (countOccurrences(output, CONTRACT) > 1) throw new Error('Duplicate bundled subagent model marker');
    verifyBundledScope(output, bundle);
    verifyBundledOwner(source, output, OWNER, [['supportsModelTools', /^supportsModelTools\d+$/]]);
  }
  return !verify && writeIfChanged(file, source, next) ? [path.relative(root, file)] : [];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, TARGET },
};
