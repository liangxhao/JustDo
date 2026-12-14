'use strict';

// Capability: retain requester tools after an ordinary top-level ACP child completes.
// Target: pristine openclaw@2026.12.10 omits the ACP child's structural spawn envelope.
// Scope: structural metadata in the disabled-admission branch used by top-level ACP spawn.
// Safety: preserve the early return, all enabled admission checks and strict completion proofs.
// Remove when: native ACP creation persists its structural envelope without enabling nested limits.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');
const {
  assertCurrentPatchContract,
  countOccurrences,
  findFilesContaining,
  isGatewayBundlePath,
  readRuntimeTextFile,
  writeIfChanged,
} = require('./_patch-utils.js');
const {
  functionRange,
  parse,
  collect,
  one,
  same,
  prepend,
  assertTargetPaths,
} = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_ACP_COMPLETION_LINEAGE_V2026_12_10';
const TARGET = 'dist/spawn-plan-ByMLgvJ0.mjs';
const OWNER = 'resolveSpawnAdmission';

function canonical(body) {
  const result = ts.transform(parse(body), [
    context => {
      const visit = node =>
        ts.isVariableDeclarationList(node)
          ? ts.factory.createVariableDeclarationList(
              ts.visitNodes(node.declarations, visit),
              ts.NodeFlags.Let,
            )
          : ts.visitEachChild(node, visit, context);
      return root => ts.visitNode(root, visit);
    },
  ]);
  try {
    return canonicalHelper(ts.createPrinter().printFile(result.transformed[0]));
  } finally {
    result.dispose();
  }
}

function transform(source, file = TARGET) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const range = functionRange(source, OWNER);
  const ast = parse(range.text);
  const fn = ast.statements[0];
  if (
    !ts.isFunctionDeclaration(fn) ||
    fn.parameters.length !== 1 ||
    !ts.isIdentifier(fn.parameters[0].name)
  )
    throw new Error(`${file}: spawn admission parameters changed`);
  const text = node => node.getText(ast);
  const params = text(fn.parameters[0].name);
  const depthDefault = `${params}.cfg.agents?.defaults?.subagents?.maxSpawnDepth ?? 5`;
  const maximum = one(
    collect(
      fn,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        same(text(node.initializer), depthDefault),
    ),
    `${file}/spawn depth`,
  );
  const nativeCapabilities = one(
    collect(
      fn,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        same(
          text(node.initializer),
          `resolveSubagentCapabilities({ depth: n + 1, maxSpawnDepth: ${text(maximum.name)} })`,
        ),
    ),
    `${file}/native capabilities`,
  );
  const helper = text(nativeCapabilities.initializer.expression);
  const senderGuard = one(
    collect(
      fn,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        same(text(node.initializer), `resolveSenderRestrictedSpawnError(${params})`),
    ),
    `${file}/sender restrictions`,
  );
  const senderRejection = one(
    collect(
      fn,
      node => ts.isIfStatement(node) && same(text(node.expression), text(senderGuard.name)),
    ),
    `${file}/sender rejection`,
  );
  const senderReturn = `function seam() { return { ok: false, error: ${text(senderGuard.name)} }; }`;
  const actualSenderReturn = `function seam() ${ts.isBlock(senderRejection.thenStatement) ? text(senderRejection.thenStatement) : `{ ${text(senderRejection.thenStatement)} }`}`;
  const guard = one(
    collect(
      fn,
      node => ts.isIfStatement(node) && same(text(node.expression), `${params}.enabled === false`),
    ),
    `${file}/disabled admission`,
  );
  if (
    guard.elseStatement ||
    senderRejection.elseStatement ||
    canonical(senderReturn) !== canonical(actualSenderReturn) ||
    senderRejection.end > guard.getStart(ast) ||
    guard.end > maximum.getStart(ast)
  )
    throw new Error(
      `${file}: disabled admission no longer follows sender checks and precedes depth`,
    );
  const replacement = `{
    const completionCapabilities = ${helper}({ depth: 1, maxSpawnDepth: ${text(maximum.initializer)} });
    return {
      ok: true,
      childSessionPatch: {
        spawnDepth: completionCapabilities.depth,
        subagentRole: completionCapabilities.role === 'main' ? null : completionCapabilities.role,
        subagentControlScope: completionCapabilities.controlScope,
      },
    };
  }`;
  const actual = canonical(
    `function seam() ${ts.isBlock(guard.thenStatement) ? text(guard.thenStatement) : `{ ${text(guard.thenStatement)} }`}`,
  );
  if (actual === canonical(`function seam() ${replacement}`)) {
    if (countOccurrences(source, CONTRACT) !== Number(!isGatewayBundlePath(file)))
      throw new Error(`${file}: duplicate or missing ACP completion lineage marker`);
    return source;
  }
  if (
    isGatewayBundlePath(file) ||
    source.includes(CONTRACT) ||
    actual !== canonical('function seam() { return { ok: true }; }')
  )
    throw new Error(
      `${file}: historical, partial or changed ACP spawn lineage; rebuild pristine runtime`,
    );
  const start = range.start + guard.thenStatement.getStart(ast);
  const end = range.start + guard.thenStatement.end;
  return prepend(source.slice(0, start) + replacement + source.slice(end), `// ${CONTRACT}\n`);
}

function processTargets(root, verify) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle);
  const files = findFilesContaining(root, `function ${OWNER}(`);
  assertTargetPaths(root, files, [TARGET, ...(bundled ? ['gateway-bundle.mjs'] : [])], 'ACP completion lineage');
  const file = path.join(root, TARGET);
  const source = readRuntimeTextFile(file);
  const next = transform(source, file);
  if ((verify || bundled) && source !== next)
    throw new Error('Native ACP completion lineage missing');
  if (bundled) {
    const output = readRuntimeTextFile(bundle);
    assertCurrentPatchContract(output, CONTRACT, bundle, false);
    if (countOccurrences(output, CONTRACT) !== 0) throw new Error('Unexpected bundled ACP completion lineage marker');
    verifyBundledOwner(source, output, OWNER);
  }
  return !verify && writeIfChanged(file, source, next) ? [path.relative(root, file)] : [];
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, TARGET, CONTRACT },
};
