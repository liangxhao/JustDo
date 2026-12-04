'use strict';

// Capability: keep normal tools on task continuations after a settled tool turn.
// Target: locked openclaw@2026.10.7 built-in Gateway runner.
// Scope: required replies with settled tool evidence and no final delivery.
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
const EARLIER_FAILURES = 'earlierToolFailuresAreSettled';
const BUILT_IN_IMPORT = 'import { n as isBuiltInOpenClawAgentHarness } from "./builtin-openclaw-Ci5YBsOb.mjs";';

const runOptions = `resumedSettledToolTurn: terminalRetryState.${STARTED} === true,
  continuationFromFirstAttempt: terminalRetryState.${FIRST_ATTEMPT} === true,
  attemptNumber: runRetryBudget.attemptsDispatched,
  canContinueSettledTools: !isRunRetryBudgetExhausted(runRetryBudget),
  delegatedSettledToolReply: terminalRetryState.delegatedSettledToolReply`;
// Native settlement matches the last tool batch. An older failed result needs its own call/result proof.
const proveEarlierToolFailures = `function ${EARLIER_FAILURES}(attempt) {
  const failures = attempt.toolMetas.filter(meta => meta.isError === true);
  if (failures.length === 0) return true;
  if (failures.some(failure => failure.replaySafe !== true)) return false;
  if (new Set(attempt.toolMetas.map(entry => entry.toolCallId)).size !== attempt.toolMetas.length) return false;
  const history = attempt.messagesSnapshot ?? [];
  const userIndex = history.findLastIndex(message => message.role === "user");
  if (userIndex < 0) return false;
  const calls = new Map();
  for (let index = userIndex + 1; index < history.length; index++) {
    const message = history[index];
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const callBlock of message.content) {
        if (callBlock?.type !== "toolCall" || typeof callBlock.id !== "string" || !callBlock.id) continue;
        const uniqueCall = !calls.has(callBlock.id) && typeof callBlock.name === "string" && callBlock.name;
        calls.set(callBlock.id, uniqueCall ? { name: callBlock.name, start: index } : null);
      }
    } else if (message.role === "toolResult") {
      const storedCall = calls.get(message.toolCallId);
      if (!storedCall || storedCall.name !== message.toolName || storedCall.result !== void 0) {
        calls.set(message.toolCallId, null);
        continue;
      }
      storedCall.result = index;
      storedCall.isError = message.isError;
    }
  }
  const latestSuccessByName = new Map();
  for (const candidate of attempt.toolMetas) {
    const succeededCall = calls.get(candidate.toolCallId);
    if (candidate.isError !== false || succeededCall?.isError !== false || succeededCall.name !== candidate.toolName) continue;
    latestSuccessByName.set(succeededCall.name, Math.max(latestSuccessByName.get(succeededCall.name) ?? -1, succeededCall.start));
  }
  return failures.every(failedTool => {
    const failedCall = calls.get(failedTool.toolCallId);
    return failedCall?.isError === true && failedCall.name === failedTool.toolName &&
      (latestSuccessByName.get(failedCall.name) ?? -1) > failedCall.result;
  });
}`;
const selectContinuation = `const noCompactionInRun = initial.attemptCompactionCount === 0 && input.terminalBase.contextRecoveryState.autoCompactionCount === 0;
const priorDelegatedToolReply = input.finalization.delegatedSettledToolReply;
const sameDelegatedToolTurn = priorDelegatedToolReply &&
  input.finalization.attemptNumber === priorDelegatedToolReply.attemptNumber + 1 && noCompactionInRun &&
  initial.sessionIdUsed === priorDelegatedToolReply.sessionId &&
  initial.sessionFileUsed === priorDelegatedToolReply.sessionFile &&
  attempt.delegatedReplyUserEntryId === priorDelegatedToolReply.userEntryId;
const currentBatch = prompt && resolveSettledToolBatchEvidence(attempt);
const toolsProvenSettled = currentBatch?.allToolsProvenSettled && currentBatch.failedToolNames.size === 0 &&
  !currentBatch.parkedCodeModeRun && !attempt.lastToolError &&
  attempt.toolMetas.every(tool => tool.asyncStarted !== true && tool.codeModeSuspended !== true) && ${EARLIER_FAILURES}(attempt);
const emptyWithoutNewTools = attempt.toolMetas.length === 0 && attempt.itemLifecycle.startedCount === 0 &&
  attempt.itemLifecycle.activeCount === 0 && attempt.itemLifecycle.completedCount === 0 &&
  isCurrentAttemptReplaySafe(attempt) && !hasAttemptTerminalState(attempt) &&
  countSettledTurnDeliveryPayloads({ payloads: prepared.payloadsWithToolMedia, attempt: initial.attempt }) === 0;
const stopReason = initial.terminalState.outcome.stopReason;
const missingToolCall = stopReason === "toolUse" && (sameDelegatedToolTurn ||
  input.finalization.continuationFromFirstAttempt && input.finalization.attemptNumber === 2 && noCompactionInRun);
const transientTranscriptFailure = initial.terminalState.outcome.status === "error" &&
  attempt.settledTurnFinalizationContext?.source === "openclaw-transcript";
const resumableToolTurn = toolsProvenSettled && (stopReason === "stop" || stopReason === "length" || transientTranscriptFailure);
const replyAssistant = resolveCurrentAttemptAssistant(attempt);
const blankStop = (stopReason === "stop" || missingToolCall) &&
  replyAssistant?.content.every(block => block.type === "thinking" || block.type === "text" && !block.text.trim());
const invisibleUnstructuredReply = replyAssistant?.content.every(block => block.type === "thinking" || block.type === "text") &&
  resolveFinalAssistantVisibleText(replyAssistant) === void 0;
const blankCutoff = sameDelegatedToolTurn && stopReason === "length" && invisibleUnstructuredReply;
const blankInterruptedReply = sameDelegatedToolTurn && transientTranscriptFailure &&
  !isTerminalAssistantError(replyAssistant) && (!replyAssistant || invisibleUnstructuredReply);
const emptyToolContinuation = input.finalization.resumedSettledToolTurn && emptyWithoutNewTools &&
  (initial.terminalState.outcome.status === "ok" && (blankStop || blankCutoff) || blankInterruptedReply);
const delegatedSettledToolReply = isDelegatedReplyRetryRun(input.terminalBase.runParams, input.finalization.harness) &&
  (!priorDelegatedToolReply || sameDelegatedToolTurn) && (resumableToolTurn || sameDelegatedToolTurn && emptyToolContinuation) &&
  noCompactionInRun && attempt.delegatedReplyUserEntryId && initial.sessionIdUsed ? {
    sessionId: initial.sessionIdUsed, sessionFile: initial.sessionFileUsed,
    userEntryId: attempt.delegatedReplyUserEntryId, attemptNumber: input.finalization.attemptNumber
  } : void 0;
const ${MARKER} = isBuiltInOpenClawAgentHarness(input.finalization.harness) &&
  !input.terminalBase.runParams.providerReviewAcknowledgment &&
  resolveReplyExpectation(input.terminalBase.runParams) === "required" &&
  input.terminalBase.runParams.sourceReplyDeliveryMode !== "message_tool_only" &&
  input.finalization.preparedAttempt.disableTools !== true &&
  input.finalization.preparedAttempt.silentExpected !== true &&
  !input.finalization.hasTerminalToolPresentation && prepared.replyDeliveryState === "missing" &&
  resolveSourceReplyDelivery(attempt, prepared.replyDeliveryState) === "missing" &&
  !isEmbeddedRunTerminalInterrupted(initial.terminalState.outcome) && !initial.terminalState.signalOwnedInterruption &&
  (delegatedSettledToolReply || !priorDelegatedToolReply &&
    (input.finalization.resumedSettledToolTurn || input.finalization.canContinueSettledTools) &&
    (resumableToolTurn || emptyToolContinuation));
const ${FIRST_ATTEMPT} = ${MARKER} && toolsProvenSettled &&
  input.finalization.attemptNumber === 1 && noCompactionInRun;
if (!${MARKER} && (!prompt || input.finalization.preparedAttempt.disableTools !== true)) return {
  ...preserveInitial("not-attempted"), terminalState: (prompt && outputLimitTerminal) || initial.terminalState
};
if (${MARKER}) input.finalization.abortSignal.throwIfAborted();`;
const admitContinuation = `if (${MARKER}) {
  assertFinalizationActive();
  return {
    ...preserveInitial("not-attempted"),
    terminalState: outputLimitTerminal ?? initial.terminalState,
    ${MARKER}: true,
    ${FIRST_ATTEMPT},
    delegatedSettledToolReply
  };
}`;
const reasoning = `const nextReasoningOnlyRetryInstruction = replyRecoveryAllowed && !input.${MARKER} ? resolveReasoningOnlyRetryInstruction(retryInput) : null;`;
const empty = `const nextEmptyResponseRetryInstruction = replyRecoveryAllowed ? (input.${MARKER} ? CONTINUATION_PROMPT : resolveEmptyResponseRetryInstruction(retryInput)) : null;`;
const markDispatch = `if (input.${MARKER}) {
  retryState.${STARTED} = true;
  retryState.${FIRST_ATTEMPT} = input.${FIRST_ATTEMPT};
  retryState.delegatedSettledToolReply = input.delegatedSettledToolReply;
  sessionPromptState.markOwnedTranscriptRetry();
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
  if (canonicalHelper(functionRange(source, EARLIER_FAILURES).text) !== canonicalHelper(proveEarlierToolFailures))
    throw new Error('settled-tool continuation must verify earlier failed and later successful tool results');
  const compare = value => canonicalHelper(`function seam(){${value}}`);
  const aliases = /\b(isBuiltInOpenClawAgentHarness|resolveReplyExpectation|isCurrentAttemptReplaySafe|hasAttemptTerminalState|countSettledTurnDeliveryPayloads|resolveSettledToolBatchEvidence|resolveReasoningOnlyRetryInstruction|resolveEmptyResponseRetryInstruction|isRunRetryBudgetExhausted|isDelegatedReplyRetryRun|resolveSourceReplyDelivery|isEmbeddedRunTerminalInterrupted|resolveCurrentAttemptAssistant|resolveFinalAssistantVisibleText|isTerminalAssistantError|CONTINUATION_PROMPT)\d+\b/g;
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
  const compareSelection = (body, bindings) => canonicalHelper(`function seam(${bindings.join(', ')}){${body}}`);
  const matchesSelection = (actual, expected) =>
    compareSelection(actual.replace(aliases, '$1'), Object.values(selectionBindings)) ===
    compareSelection(expected, Object.keys(selectionBindings));
  const noCompaction = one(bindings.filter(node => node.name.getText(prepare) === 'noCompactionInRun'), 'settled continuation scope');
  const selectAt = statements.indexOf(noCompaction.parent.parent);
  const selectionExit = one(statements.filter(node => ts.isIfStatement(node) &&
    ts.isReturnStatement(node.thenStatement) && same(node.expression.getText(prepare),
      `!${MARKER} && (!${prompt.name.getText(prepare)} || ${prepareInput}.finalization.preparedAttempt.disableTools !== true)`)),
  'execution permission before isolated finalization');
  const selected = statements.slice(selectAt, statements.indexOf(selectionExit) + 2)
    .map(node => node.getText(prepare)).join('\n');
  const admit = one(statements.filter(node => ts.isIfStatement(node) && ts.isBlock(node.thenStatement) &&
    node.expression.getText(prepare) === MARKER), 'settled-tool continuation admission');
  const authority = statements[statements.indexOf(admit) - 1];
  if (!matchesSelection(selected, selectContinuation) || !ts.isIfStatement(authority) ||
      !ts.isThrowStatement(authority.thenStatement) || authority.expression.getText(prepare) !== '!assertFinalizationActive' ||
      !matchesSelection(admit.getText(prepare), admitContinuation))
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
    ts.isBinaryExpression(node.expression) && node.expression.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
    same(node.expression.getText(terminal), 'retryState.emptyResponseAttempts += 1')), 'native empty-reply retry dispatch');
  const dispatchStatements = dispatch.parent.statements;
  if (!matches(dispatchStatements[dispatchStatements.indexOf(dispatch) + 1].getText(terminal), bindInput(markDispatch, terminalInput)))
    throw new Error('settled-tool continuation must record the retry when dispatched');

  const run = parse(functionRange(source, LOOP).text);
  const call = one(collect(run, node => ts.isCallExpression(node) &&
    node.expression.getText(run) === PREPARE), 'native terminal preparation call');
  const options = collect(call, node => ts.isPropertyAssignment(node) &&
    ['canContinueSettledTools', 'resumedSettledToolTurn', 'continuationFromFirstAttempt', 'attemptNumber',
      'delegatedSettledToolReply'].includes(node.name.getText(run)));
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
  const withEarlierFailureProof = replace(prepared, /async function prepareTerminalWithSettledTurnFinalization\(/u,
    `${proveEarlierToolFailures}\n$&`);
  const terminal = editOwner(withEarlierFailureProof, TERMINAL, text => {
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

module.exports = { applyPatch, verifyPatch, __testing: { TARGET, PREPARE, TERMINAL, transform, verifyCurrent } };
