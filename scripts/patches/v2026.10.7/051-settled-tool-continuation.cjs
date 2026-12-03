'use strict';

// Capability: keep normal tools in empty-reply recovery after a settled tool turn.
// Target: locked openclaw@2026.10.7 built-in Gateway runner.
// Scope: required replies after a clean stop, including a missing call on the directly resumed attempt.
// Safety: continue from the native transcript using existing permissions and retry budgets.
// Remove when: native recovery covers blank stops after settled reads and writes, including exhaustion.

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const { readRuntimeTextFile, replaceUniquePattern, writeIfChanged } = require('./_patch-utils.js');
const { collect, functionRange, one, parse, same } = require('./prepared-read-patch-shapes.js');

const TARGET = 'dist/embedded-agent-DAqZgJpR.mjs';
const PREPARE = 'prepareTerminalWithSettledTurnFinalization';
const TERMINAL = 'resolveEmbeddedRunTerminal';
const LOOP = 'runPreparedEmbeddedLoop';
const MARKER = 'settledToolContinuation';
const STARTED = 'settledToolContinuationStarted';
const FIRST_ATTEMPT = 'settledToolContinuationFromFirstAttempt';
const BUILT_IN_IMPORT = 'import { n as isBuiltInOpenClawAgentHarness } from "./builtin-openclaw-Ci5YBsOb.mjs";';
const INSTRUCTION = 'Continue the task from the current conversation.';

const runOptions = `resumedSettledToolTurn: terminalRetryState.${STARTED} === true,
  continuationFromFirstAttempt: terminalRetryState.${FIRST_ATTEMPT} === true,
  attemptNumber: runRetryBudget.attemptsDispatched,
  canContinueSettledTools: !isRunRetryBudgetExhausted(runRetryBudget)`;
const selectContinuation = `const toolTurnOwesReply = prompt || (input.finalization.resumedSettledToolTurn && !input.toolCallRecoveryHandled);
const noCompactionInRun = initial.attemptCompactionCount === 0 && input.terminalBase.contextRecoveryState.autoCompactionCount === 0;
const missingCallAfterSettledTools = !prompt &&
  input.finalization.continuationFromFirstAttempt && input.finalization.attemptNumber === 2 &&
  noCompactionInRun && initial.terminalState.outcome.stopReason === "toolUse" &&
  attempt.toolMetas.length === 0 && attempt.itemLifecycle.completedCount === 0 &&
  isCurrentAttemptReplaySafe(attempt);
let ${MARKER} = false;
let ${FIRST_ATTEMPT} = false;
if (toolTurnOwesReply &&
    (input.finalization.resumedSettledToolTurn || input.finalization.canContinueSettledTools) &&
    isBuiltInOpenClawAgentHarness(input.finalization.harness) &&
    resolveReplyExpectation(input.terminalBase.runParams) === "required" &&
    input.terminalBase.runParams.sourceReplyDeliveryMode !== "message_tool_only" &&
    initial.terminalState.outcome.status === "ok" &&
    (initial.terminalState.outcome.stopReason === "stop" || missingCallAfterSettledTools) &&
    initial.attemptAssistant?.content.every((block) => block.type === "thinking" || block.type === "text" && !block.text.trim())) {
  const batch = prompt && resolveSettledToolBatchEvidence(attempt);
  ${MARKER} = batch ? batch.allToolsProvenSettled && !batch.parkedCodeModeRun && !attempt.lastToolError :
    attempt.itemLifecycle.startedCount === 0 && attempt.itemLifecycle.activeCount === 0 &&
    !hasAttemptTerminalState(attempt) && !input.finalization.hasTerminalToolPresentation && prepared.replyDeliveryState === "missing" &&
    countSettledTurnDeliveryPayloads({ payloads: prepared.payloadsWithToolMedia, attempt: initial.attempt }) === 0;
  ${FIRST_ATTEMPT} = ${MARKER} && batch?.failedToolNames.size === 0 &&
    input.finalization.attemptNumber === 1 && noCompactionInRun &&
    attempt.toolMetas.every((tool) => tool.isError !== true && tool.asyncStarted !== true && tool.codeModeSuspended !== true);
}
if (!prompt && !${MARKER}) return preserveInitial("not-attempted");`;
const admitContinuation = `if (${MARKER}) {
  assertFinalizationActive();
  return {
    ...preserveInitial("not-attempted"),
    ${MARKER}: true,
    ${FIRST_ATTEMPT}
  };
}`;
const reasoning = `const nextReasoningOnlyRetryInstruction = replyRecoveryAllowed && !input.${MARKER} ? resolveReasoningOnlyRetryInstruction(retryInput) : null;`;
const empty = `const nextEmptyResponseRetryInstruction = replyRecoveryAllowed ? (input.${MARKER} ? ${JSON.stringify(INSTRUCTION)} : resolveEmptyResponseRetryInstruction(retryInput)) : null;`;
const markDispatch = `if (input.${MARKER}) {
  retryState.${STARTED} = true;
  retryState.${FIRST_ATTEMPT} = input.${FIRST_ATTEMPT};
}`;
// Native reply evidence excludes progress text. Keep actual payloads for publication.
const replyPayloadCount = input => `${input}.${MARKER} ? 0 : payloadCount`;

function editOwner(source, owner, edit) {
  const { start, end, text } = functionRange(source, owner);
  return source.slice(0, start) + edit(text) + source.slice(end);
}

function verifyCurrent(source, raw = true) {
  if (raw && source.split(BUILT_IN_IMPORT).length !== 2)
    throw new Error('settled-tool continuation requires the built-in harness binding from patch 046');
  const compare = value => canonicalHelper(`function seam(){${value}}`);
  const aliases = /\b(isBuiltInOpenClawAgentHarness|resolveReplyExpectation|isCurrentAttemptReplaySafe|hasAttemptTerminalState|countSettledTurnDeliveryPayloads|resolveSettledToolBatchEvidence|resolveReasoningOnlyRetryInstruction|resolveEmptyResponseRetryInstruction|isRunRetryBudgetExhausted)\d+\b/g;
  const matches = (actual, expected) => compare(actual.replace(aliases, '$1')) === compare(expected);
  const bindInput = (value, name) => value.replace(/\binput\b/g, () => name);
  const prepare = parse(functionRange(source, PREPARE).text);
  const prepareOwner = prepare.statements[0];
  const prepareInput = prepareOwner.parameters[0].name.getText(prepare);
  const statements = prepareOwner.body.statements;
  const bindings = statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]);
  const initial = one(bindings.filter(node => node.initializer?.getText(prepare) === `${prepareInput}.initial`), 'original terminal');
  const attempt = one(bindings.filter(node => node.initializer?.getText(prepare) === `${initial.name.getText(prepare)}.attempt`), 'original attempt');
  const prepared = one(bindings.filter(node => (node.parent.flags & ts.NodeFlags.Let) !== 0 &&
    node.initializer && ts.isCallExpression(node.initializer) &&
    /^prepareEmbeddedRunTerminal\d*$/u.test(node.initializer.expression.getText(prepare))), 'prepared terminal');
  const prompt = one(bindings.filter(node => node.initializer && collect(node.initializer, child =>
    ts.isCallExpression(child) && /^resolveSettledTurnFinalizationRequest\d*$/u.test(child.expression.getText(prepare))).length), 'native finalization selection');
  const selectionBindings = { input: prepareInput, initial: initial.name.getText(prepare), attempt: attempt.name.getText(prepare),
    prepared: prepared.name.getText(prepare), prompt: prompt.name.getText(prepare) };
  const bindSelection = value => value.replace(/(?<!\.)\b(input|initial|attempt|prepared|prompt)\b(?!\s*:)/g,
    name => selectionBindings[name]);
  const selectAt = statements.indexOf(prompt.parent.parent) + 1;
  const selected = statements.slice(selectAt, selectAt + 7).map(node => node.getText(prepare)).join('\n');
  const admit = one(statements.filter(node => ts.isIfStatement(node) &&
    node.expression.getText(prepare) === MARKER), 'settled-tool continuation admission');
  const authority = statements[statements.indexOf(admit) - 1];
  if (!matches(selected, bindSelection(selectContinuation)) || !ts.isIfStatement(authority) ||
      !ts.isThrowStatement(authority.thenStatement) || authority.expression.getText(prepare) !== '!assertFinalizationActive' ||
      !matches(admit.getText(prepare), bindSelection(admitContinuation)))
    throw new Error('settled-tool continuation must follow native reply and authority admission');

  const terminal = parse(functionRange(source, TERMINAL).text);
  const terminalInput = terminal.statements[0].parameters[0].name.getText(terminal);
  const facts = one(collect(terminal, node => ts.isVariableDeclaration(node) &&
    node.name.getText(terminal) === 'terminalFacts'), 'native terminal recovery facts');
  const count = one(facts.initializer.properties.filter(node => ts.isPropertyAssignment(node) &&
    node.name.getText(terminal) === 'payloadCount'), 'native terminal reply payload count');
  if (!same(count.initializer.getText(terminal), replyPayloadCount(terminalInput)))
    throw new Error('settled-tool continuation must distinguish progress from a final reply');
  for (const [name, expected] of [['nextReasoningOnlyRetryInstruction', reasoning], ['nextEmptyResponseRetryInstruction', empty]]) {
    const declaration = one(collect(terminal, node => ts.isVariableDeclaration(node) &&
      node.name.getText(terminal) === name), name);
    if (!matches(declaration.parent.parent.getText(terminal), bindInput(expected, terminalInput)))
      throw new Error('settled-tool continuation must use the existing bounded terminal retry');
  }
  const dispatch = one(collect(terminal, node => ts.isExpressionStatement(node) &&
    same(node.expression.getText(terminal), 'retryState.emptyResponseAttempts += 1')), 'native empty-reply retry dispatch');
  const dispatchStatements = dispatch.parent.statements;
  if (!matches(dispatchStatements[dispatchStatements.indexOf(dispatch) + 1].getText(terminal), bindInput(markDispatch, terminalInput)))
    throw new Error('settled-tool continuation must record the retry when dispatched');

  const run = parse(functionRange(source, LOOP).text);
  const call = one(collect(run, node => ts.isCallExpression(node) &&
    node.expression.getText(run) === PREPARE), 'native terminal preparation call');
  const options = collect(call, node => ts.isPropertyAssignment(node) &&
    ['canContinueSettledTools', 'resumedSettledToolTurn', 'continuationFromFirstAttempt', 'attemptNumber'].includes(node.name.getText(run)));
  if (!matches(`return { ${options.map(node => node.getText(run)).join(', ')} };`, `return { ${runOptions} };`))
    throw new Error('settled-tool continuation must retain the native run budget and retry state');
}

function transform(source) {
  if (source.includes(STARTED) || source.includes('settledReadOnlyContinuation') || source.includes('allowSettledReadOnlyContinuation')) {
    verifyCurrent(source);
    return source;
  }
  const replace = (text, pattern, replacement) => replaceUniquePattern(text, pattern, replacement, 'settled-tool continuation');
  const prepared = editOwner(source, PREPARE, text => {
    const selected = replace(text, /if \(!prompt\) return preserveInitial\("not-attempted"\);/u, selectContinuation);
    return replace(selected, /if \(!assertFinalizationActive\) throw new Error\("admitted run authority is no longer active"\);/u,
      `$&\n\t${admitContinuation}`);
  });
  const terminal = editOwner(prepared, TERMINAL, text => {
    const facts = replace(text, /(const terminalFacts = \{\r?\n\t\t)payloadCount,/u,
      `$1payloadCount: ${replyPayloadCount('input')},`);
    const selected = replace(facts,
      /const nextReasoningOnlyRetryInstruction = replyRecoveryAllowed \? resolveReasoningOnlyRetryInstruction\(retryInput\) : null;/u, reasoning);
    const retry = replace(selected,
      /const nextEmptyResponseRetryInstruction = replyRecoveryAllowed \? resolveEmptyResponseRetryInstruction\(retryInput\) : null;/u, empty);
    return replace(retry, /retryState\.emptyResponseAttempts \+= 1;/u, `$&\n\t\t${markDispatch}`);
  });
  const result = editOwner(terminal, LOOP, text => replace(text,
    /hasTerminalToolPresentation: Boolean\(terminalToolPresentationText\),/u,
    `$&\n\t\t\t\t\t${runOptions},`));
  verifyCurrent(result);
  return result;
}

function applyPatch(root) {
  if (fs.existsSync(path.join(root, 'gateway-bundle.mjs'))) {
    verifyPatch(root);
    return [];
  }
  const file = path.join(root, TARGET);
  const source = readRuntimeTextFile(file);
  return writeIfChanged(file, source, transform(source)) ? [TARGET] : [];
}

function verifyPatch(root) {
  const file = path.join(root, TARGET);
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(file)) verifyCurrent(readRuntimeTextFile(file));
  else if (!fs.existsSync(bundle)) throw new Error('missing native settled-tool continuation owner');
  if (fs.existsSync(bundle)) verifyCurrent(readRuntimeTextFile(bundle), false);
}

module.exports = { applyPatch, verifyPatch, __testing: { TARGET, PREPARE, TERMINAL, transform } };
