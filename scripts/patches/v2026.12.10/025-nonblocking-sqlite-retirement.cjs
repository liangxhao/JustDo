'use strict';

// Capability: retire standalone SQLite handles without blocking other writers.
// Target: OpenClaw v2026.12.10 primary WAL owner used by Workboard and Logbook.
// Scope: zero busy timeout only around the final checkpoint on a retiring handle.
// Safety: preserve stop() joining, beginClose(), invalidation, results and leases.
// Remove when: native final checkpoints no longer block concurrent foreground writers.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { parseExpressionAt } = require('acorn');
const {
  assertCurrentPatchContract,
  isGatewayBundlePath,
  writeIfChanged,
} = require('./_patch-utils.js');

const CONTRACT = 'SQLITE_RETIREMENT_CHECKPOINT_V2026_12_10';
const NAME = 'configureSqliteWalMaintenance';
const WAL_OWNER = 'dist/sqlite-wal-C6kMudB-.mjs';
function collect(node, predicate) {
  const found = [];
  const visit = current => {
    if (predicate(current)) found.push(current);
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}
function unique(items, label) {
  if (items.length !== 1)
    throw new Error(`${label}: expected one native boundary, got ${items.length}`);
  return items[0];
}
function transform(source, file = '<runtime>') {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const start = unique([...source.matchAll(/\bfunction configureSqliteWalMaintenance\(/gu)], file).index;
  const owner = parseExpressionAt(source, start, { ecmaVersion: 'latest', sourceType: 'module' });
  const ast = ts.createSourceFile(
    'runtime.js',
    source.slice(start, owner.end),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const fn = unique(
    collect(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === NAME),
    file,
  );
  if (fn.parameters.length !== 2 || !ts.isIdentifier(fn.parameters[0].name))
    throw new Error(`${file}: native WAL parameters changed`);
  const database = fn.parameters[0].name.getText(ast);
  const arrow = name =>
    unique(
      collect(
        fn.body,
        node =>
          ts.isPropertyAssignment(node) &&
          node.name.getText(ast) === name &&
          ts.isArrowFunction(node.initializer) &&
          (ts.isParenthesizedExpression(node.initializer.body) ||
            (ts.isBlock(node.initializer.body) && node.initializer.body.statements.length > 0)),
      ),
      `${file}: ${name}`,
    ).initializer;
  const close = arrow('close');
  const stop = arrow('stop');
  const body = close.body;
  const comma = ts.isParenthesizedExpression(body) ? body.expression : undefined;
  const begin = ts.isBlock(body) ? body.statements[0] : undefined;
  const beginExpression = begin && ts.isExpressionStatement(begin)
    ? (ts.isVoidExpression(begin.expression) ? begin.expression.expression : begin.expression)
    : comma && ts.isBinaryExpression(comma) && comma.operatorToken.kind === ts.SyntaxKind.CommaToken
      ? comma.left : undefined;
  if (
    !beginExpression ||
    !ts.isCallExpression(beginExpression) ||
    beginExpression.arguments.length !== 0 ||
    !ts.isIdentifier(beginExpression.expression)
  )
    throw new Error(`${file}: retirement must retain native beginClose admission`);
  const beginName = beginExpression.expression.text;
  if (
    !collect(
      stop.body,
      node =>
        ts.isAwaitExpression(node) &&
        ts.isCallExpression(node.expression) &&
        node.expression.expression.getText(ast) === beginName,
    ).length ||
    !collect(
      stop.body,
      node =>
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'stop',
    ).length
  )
    throw new Error(`${file}: native asynchronous maintenance joining changed`);
  const candidate = unique(
    collect(
      close.body,
      node =>
        ts.isCallExpression(node) &&
        node.arguments.length === 1 &&
        ts.isArrowFunction(node.arguments[0]) &&
        ts.isCallExpression(node.arguments[0].body),
    ),
    `${file}: retirement checkpoint`,
  ).arguments[0].body;
  const patched = candidate.arguments.length === 3;
  const checkpoint =
    patched && ts.isArrowFunction(candidate.arguments[2]) ? candidate.arguments[2].body : candidate;
  const parameter = close.parameters[0]?.name.getText(ast);
  if (
    !parameter ||
    !ts.isCallExpression(checkpoint) ||
    checkpoint.arguments.length !== 1 ||
    !ts.isBinaryExpression(checkpoint.arguments[0]) ||
    checkpoint.arguments[0].operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken ||
    checkpoint.arguments[0].left.getText(ast) !== `${parameter}?.checkpointMode`
  )
    throw new Error(`${file}: native close mode or checkpoint result changed`);
  const invalidation = collect(
    close.body,
    node =>
      (ts.isIfStatement(node) &&
        ts.isReturnStatement(node.thenStatement) &&
        node.thenStatement.expression?.kind === ts.SyntaxKind.FalseKeyword) ||
      (ts.isConditionalExpression(node) &&
        /^(?:false|!1)$/u.test(node.whenTrue.getText(ast)) &&
        node.whenFalse.getStart(ast) <= candidate.getStart(ast) &&
        node.whenFalse.end >= candidate.end) ||
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        ts.isPrefixUnaryExpression(node.left) &&
        node.left.operator === ts.SyntaxKind.ExclamationToken &&
        node.right.getStart(ast) <= candidate.getStart(ast) &&
        node.right.end >= candidate.end),
  );
  if (invalidation.length !== 1) throw new Error(`${file}: native invalidation guard changed`);
  const helpers = new Set(
    collect(
      fn.body,
      node =>
        ts.isCallExpression(node) &&
        node.arguments.length === 3 &&
        node.arguments[0].getText(ast) === database &&
        node.arguments[1].getText(ast) === '0' &&
        ts.isArrowFunction(node.arguments[2]) &&
        ts.isCallExpression(node.arguments[2].body) &&
        (node.arguments[2].body.expression.getText(ast) === checkpoint.expression.getText(ast) ||
          (ts.isStringLiteralLike(node.arguments[2].body.arguments[0]) &&
            node.arguments[2].body.arguments[0].text === 'TRUNCATE')),
    ).map(node => node.expression.getText(ast)),
  );
  const helper = unique([...helpers], `${file}: native temporary busy-timeout helper`);
  if (patched) {
    if (
      candidate.expression.getText(ast) !== helper ||
      candidate.arguments[0].getText(ast) !== database ||
      candidate.arguments[1].getText(ast) !== '0'
    )
      throw new Error(`${file}: partial retirement checkpoint`);
    assertCurrentPatchContract(source, CONTRACT, file, !isGatewayBundlePath(file));
    return source;
  }
  if (source.includes(CONTRACT)) throw new Error(`${file}: partial retirement marker`);
  const next =
    source.slice(0, start + candidate.getStart(ast)) +
    `${helper}(${database}, 0, () => ${checkpoint.getText(ast)})` +
    source.slice(start + candidate.end);
  const header = next.startsWith('#!') ? next.indexOf('\n') + 1 : 0;
  return next.slice(0, header) + `// ${CONTRACT}\n` + next.slice(header);
}
function processTargets(root, verify) {
  const files = [path.join(root, WAL_OWNER)];
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) files.push(bundle);
  const plans = files.map(file => {
    const source = fs.readFileSync(file, 'utf8');
    const next = transform(source, file);
    return { file, source, next };
  });
  // The final bundle may omit source markers. Its verified behavior, like each
  // native copy, must already be current or require the same pristine pass.
  const current = plans.filter(({ source, next }) => source === next);
  if (current.length > 0 && current.length !== plans.length)
    throw new Error('Mixed pristine and patched SQLite retirement copies');
  if (verify && current.length !== plans.length)
    throw new Error('SQLite retirement checkpoint missing');
  return plans.flatMap(({ file, source, next }) =>
    !verify && writeIfChanged(file, source, next) ? [path.relative(root, file)] : [],
  );
}
module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, CONTRACT },
};
