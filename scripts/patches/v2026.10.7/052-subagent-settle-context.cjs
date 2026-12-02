'use strict';

// Capability: omit child results already carried by the current settlement turn.
// Target: locked openclaw@2026.10.7, before upstream #171939.
// Scope: built-in attempt prompt and its subagent runtime facts.
// Safety: use native run identity and retain other turns, pending results and scheduled retries.
// Remove when: native runtime facts exclude the exact unscheduled dispatching wake.

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const {
  readRuntimeTextFile,
  replaceUniquePattern,
  writeIfChanged,
} = require('./_patch-utils.js');
const { collect, functionRange, one, parse, same } = require('./prepared-read-patch-shapes.js');

const TARGET = 'dist/attempt-system-prompt-prepare-77TR2SVS.mjs';
const IDENTITY = 'subagent-requester-settle-identity-BTPEwktB.mjs';
const IDENTITY_OWNER = 'isRequesterSettleWakeForRun';
const ACTIVE_CONTEXT = 'buildActiveSubagentRuntimeContext';
const RUNTIME_FACTS = 'buildRuntimeFactsContext';
const PREPARE_PROMPT = 'prepareEmbeddedAttemptPromptContext';
const IMPORT = `import { s as ${IDENTITY_OWNER} } from "./${IDENTITY}";`;
const PENDING = 'visible.filter(hasOutstandingCompletion)';
const FILTER = `${PENDING}.filter((entry) => !(
  params.runId && entry.requesterSettleWake?.status === "dispatching" &&
  entry.requesterSettleWake.nextAttemptAt === undefined && ${IDENTITY_OWNER}({
    entry,
    runId: params.runId,
    requesterSessionKey: controllerSessionKey,
    requesterAgentId: agentId,
    runsById: snapshot
  })
))`;

function editOwner(source, name, edit) {
  const { start, end, text } = functionRange(source, name);
  const updated = edit(text);
  return updated === text ? source : source.slice(0, start) + updated + source.slice(end);
}

function forwardRunId(source, owner, callee, verify) {
  return editOwner(source, owner, text => {
    const tree = parse(text);
    const parameter = tree.statements[0].parameters[0].name.getText(tree);
    const fromAttempt = owner === PREPARE_PROMPT;
    const attemptBinding = fromAttempt
      ? /^const \{ (?:attempt: )?(attempt\d*) \} = (\w+);$/u.exec(tree.statements[0].body.statements[0].getText(tree))
      : null;
    if (fromAttempt && attemptBinding?.[2] !== parameter) throw new Error(`${owner}: missing admitted attempt`);
    const current = attemptBinding ? attemptBinding[1] : parameter;
    const call = one(collect(tree, node => ts.isCallExpression(node) &&
      ts.isAwaitExpression(node.parent) && node.expression.getText(tree) === callee), `${owner} runtime facts call`);
    const [options] = call.arguments;
    if (call.arguments.length !== 1 || !ts.isObjectLiteralExpression(options) ||
        !options.properties.every(prop => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)))
      throw new Error(`${owner}: runtime facts arguments changed`);
    const properties = new Map(options.properties.map(prop => [prop.name.text, prop]));
    if (properties.size !== options.properties.length) throw new Error(`${owner}: duplicate runtime facts arguments`);
    const route = fromAttempt
      ? { sessionId: `${current}.sessionId`, sessionKey: `${current}.sessionKey`, agentId: `${parameter}.sessionAgentId` }
      : { controllerAgentId: `${current}.agentId`, controllerSessionKey: `${current}.sessionKey` };
    if (Object.entries(route).some(([key, expected]) => properties.get(key)?.initializer.getText(tree) !== expected))
      throw new Error(`${owner}: missing native requester binding`);
    const expected = `${current}.runId`;
    const runId = properties.get('runId');
    if (verify) {
      if (runId?.initializer.getText(tree) !== expected)
        throw new Error(`${owner}: missing exact current run identity`);
      return text;
    }
    const anchor = properties.get(fromAttempt ? 'sessionId' : 'controllerAgentId');
    if (runId || text[anchor.end] !== ',')
      throw new Error(`${owner}: unexpected run identity layout`);
    const start = anchor.getStart(tree);
    const indent = text.slice(text.lastIndexOf('\n', start) + 1, start);
    const offset = anchor.end + 1;
    return text.slice(0, offset) + `\n${indent}runId: ${expected},` + text.slice(offset);
  });
}

function changeContext(source, verify) {
  const context = editOwner(source, ACTIVE_CONTEXT, text => {
    const tree = parse(text);
    const owner = tree.statements[0];
    const pending = one(collect(owner, node => ts.isVariableDeclaration(node) && /^pending\d*$/u.test(node.name.getText(tree))),
      `${ACTIVE_CONTEXT} pending child results`);
    const initializer = pending.initializer;
    if (!initializer || !ts.isCallExpression(initializer) || !ts.isPropertyAccessExpression(initializer.expression) ||
        initializer.expression.name.text !== 'toSorted' || initializer.arguments.length !== 1)
      throw new Error('unexpected active subagent context projection');
    const selected = initializer.expression.expression;
    if (verify) {
      const params = owner.parameters[0].name.getText(tree);
      const block = pending.parent.parent.parent;
      const callback = block.parent;
      if (!ts.isArrowFunction(callback) || !ts.isCallExpression(callback.parent) ||
          callback.parent.expression.getText(tree) !== 'withSubagentRunReadSnapshot' || callback.parent.arguments[2] !== callback)
        throw new Error('native registry snapshot owner changed');
      const snapshot = callback.parameters[1].name.getText(tree);
      const requesterBindings = owner.body.statements.map(statement =>
        /^const (agentId\d*) = (params\d*)\.controllerAgentId \?\? parseAgentSessionKey\((controllerSessionKey\d*)\)\?\.agentId;$/u.exec(statement.getText(tree)))
        .filter(Boolean);
      const [, agentId, receiver, controllerSessionKey] = one(requesterBindings, 'native requester binding');
      const visible = one(collect(block, node => ts.isVariableDeclaration(node) && /^visible\d*$/u.test(node.name.getText(tree))),
        'visible native child rows');
      if (params !== receiver || visible.initializer?.getText(tree) !== `[...${snapshot}.values()].filter(isVisible)`)
        throw new Error('native settlement filter owner changed');
      const expected = FILTER.replace(/\b(params|controllerSessionKey|agentId|snapshot|visible)\b/gu,
        name => ({ params, controllerSessionKey, agentId, snapshot, visible: visible.name.getText(tree) })[name]);
      if (!same(selected.getText(tree), expected)) throw new Error('missing exact settlement turn filter');
      return text;
    }
    if (pending.name.getText(tree) !== 'pending' || selected.getText(tree) !== PENDING)
      throw new Error('unexpected active subagent context projection');
    const start = selected.getStart(tree);
    const lineStart = text.lastIndexOf('\n', pending.getStart(tree)) + 1;
    const indent = /^[\t ]*/u.exec(text.slice(lineStart))[0];
    return text.slice(0, start) + FILTER.replaceAll('\n', `\n${indent}`) + text.slice(selected.end);
  });
  const facts = forwardRunId(context, RUNTIME_FACTS, ACTIVE_CONTEXT, verify);
  return forwardRunId(facts, PREPARE_PROMPT, RUNTIME_FACTS, verify);
}

function verifyCurrent(source, nativeIdentity) {
  if (nativeIdentity) {
    const actual = functionRange(source, IDENTITY_OWNER).text;
    if (canonicalHelper(actual) !== canonicalHelper(nativeIdentity))
      throw new Error('bundled settlement identity changed');
  } else {
    const tree = parse(source);
    const imports = tree.statements.filter(statement => ts.isImportDeclaration(statement) && statement.getText(tree) === IMPORT);
    one(imports, 'exact native settlement identity import');
  }
  changeContext(source, true);
}

function transform(source) {
  if (source.includes(IDENTITY_OWNER)) {
    verifyCurrent(source);
    return source;
  }
  const patched = replaceUniquePattern(changeContext(source, false),
    /^import \{ f as subagentRuns \} from "\.\/subagent-registry-memory-CNma7uLS\.mjs";$/mu,
    match => `${match}\n${IMPORT}`, 'subagent registry imports');
  verifyCurrent(patched);
  return patched;
}

function verifyIdentityExport(root) {
  const source = readRuntimeTextFile(path.join(root, 'dist', IDENTITY));
  const tree = parse(source);
  const exported = tree.statements.flatMap(statement => ts.isExportDeclaration(statement) && !statement.moduleSpecifier &&
    statement.exportClause && ts.isNamedExports(statement.exportClause) ? [...statement.exportClause.elements] : []);
  const entry = one(exported.filter(element => element.name.text === 's'), 'native settlement identity export');
  if (entry.propertyName?.text !== IDENTITY_OWNER) throw new Error('native settlement identity export changed');
  return functionRange(source, IDENTITY_OWNER).text;
}

function applyPatch(root) {
  if (fs.existsSync(path.join(root, 'gateway-bundle.mjs'))) {
    verifyPatch(root);
    return [];
  }
  verifyIdentityExport(root);
  const file = path.join(root, TARGET);
  const source = readRuntimeTextFile(file);
  return writeIfChanged(file, source, transform(source)) ? [TARGET] : [];
}

function verifyPatch(root) {
  const nativeIdentity = verifyIdentityExport(root);
  verifyCurrent(readRuntimeTextFile(path.join(root, TARGET)));
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) verifyCurrent(readRuntimeTextFile(bundle), nativeIdentity);
}

module.exports = { applyPatch, verifyPatch, __testing: { TARGET, IDENTITY, transform, verifyCurrent } };
