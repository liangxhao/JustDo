'use strict';

// Capability: configure same-run recovery for tool-free finalization and empty delegated replies.
// Target: locked openclaw@2026.10.7 built-in isolated finalizer and embedded run loop.
// Scope: empty output, plus classified pre-output transport failures during tool-free finalization.
// Safety: retain the original run, native replay and delivery guards, Stop and the original failure.
// Remove when: native finalization and delegated empty replies use equivalent bounded recovery.

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const retryPolicy = require('../../../src/shared/cowork/automaticErrorRetryPolicy.json');
const { canonicalHelper } = require('../../openclaw/native-support-contract.cjs');
const { readRuntimeTextFile, replaceUniquePattern, writeIfChanged } = require('./_patch-utils.js');
const { functionRange, parse, collect, one, same } = require('./prepared-read-patch-shapes.js');

const TARGETS = {
  projection: 'dist/settled-turn-finalization-result-36KdhcIS.mjs',
  harness: 'dist/builtin-openclaw-Ci5YBsOb.mjs',
  loop: 'dist/embedded-agent-DAqZgJpR.mjs',
};
const OWNER = {
  projection: 'projectSettledTurnFinalizationAttemptResult',
  harness: 'createOpenClawAgentHarness',
  loop: 'prepareTerminalWithSettledTurnFinalization',
};
const IMPORTS = {
  projection: [
    'import { i as isBillingAssistantError, o as isRateLimitAssistantError, r as isAuthAssistantError } from "./assistant-message-failures-CF-JUhOf.mjs";',
    'import { t as isRetryableAssistantError } from "./retry-pTOWJTiy.mjs";',
    'import { a as resolveRetryAfterMs, n as extractFailoverHttpStatus } from "./retry-evidence-BU61_01P.mjs";',
  ],
  harness: [],
  loop: [
    'import { n as isBuiltInOpenClawAgentHarness } from "./builtin-openclaw-Ci5YBsOb.mjs";',
    'import { s as isSubagentSessionKey } from "./session-key-utils-CDyBC9Gn.mjs";',
  ],
};
const KIND = 'settled-finalization-provider-retry';
const TERMINAL = 'resolveEmbeddedRunTerminal';
const RUN_LOOP = 'runPreparedEmbeddedLoop';
const ATTEMPT_RESULT = 'completeEmbeddedAttemptResult';
// The native attempt owner only captures this transcript for a transient provider interruption.
// This budget check runs after the native finalizer has proved tool settlement and reply custody.
const retryEligible = input => `terminalFallbackAllowed &&
  (!terminalFailed || ${input}.initial.attempt.settledTurnFinalizationContext?.source === "openclaw-transcript") &&
  isBuiltInOpenClawAgentHarness(${input}.finalization.harness)`;
const configuredRetryCount = config =>
  `${config}?.plugins?.entries?.["runtime-services"]?.config?.settledFinalizationMaxRetries`;
const validRetryCount = count => `Number.isSafeInteger(${count}) && ${count} >= 0 &&
      ${count} <= ${retryPolicy.maxContinuations} ? ${count} : ${retryPolicy.defaultMaxContinuations}`;
const configuredReplyRetryLimit = `function resolveConfiguredReplyRetryLimit(config) {
  const count = ${configuredRetryCount('config')};
  return ${validRetryCount('count')};
}`;
const delegatedReplyRetryRun = `function isDelegatedReplyRetryRun(params, harness) {
  return params.lane === AGENT_LANE_SUBAGENT && isSubagentSessionKey(params.sessionKey) &&
    params.spawnedBy && !params.swarmCollector && !params.providerReviewAcknowledgment &&
    isBuiltInOpenClawAgentHarness(harness);
}`;
const delegatedReplyUserEntry = `function readDelegatedReplyUserEntryId(attempt, sessionManager, assistant, finalizationContext) {
  const stopReason = assistant?.stopReason;
  if (!attempt.spawnedBy || !isSubagentSessionKey(attempt.sessionKey) ||
      attempt.swarmCollector || attempt.providerReviewAcknowledgment ||
      (finalizationContext?.source !== "openclaw-transcript" && stopReason !== "length" &&
        ((stopReason !== "stop" && stopReason !== "toolUse") ||
          !assistant.content.every(block => block.type === "thinking" || block.type === "text" && !block.text.trim())))) return;
  try {
    return sessionManager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "user" &&
      !(entry.message.display === false && entry.message.provenance?.kind === "internal_system"))?.id;
  } catch {
    return;
  }
}`;
const delegatedReplyUserEntryValue = (attempt, runtime, assistant) =>
  `readDelegatedReplyUserEntryId(${attempt}, ${runtime}.sessionManager, ${assistant}, settledTurnFinalizationContext)`;
const finalizationRetryCount = input => `resolveConfiguredReplyRetryLimit(${input}.finalization.preparedAttempt.config)`;
const attemptLimit = 'finalizationProviderRetryAllowed ? 1 + finalizationRetryCount : MAX_EMPTY_SETTLED_FINALIZATION_ATTEMPTS';
const emptyLoopCondition = 'finalization.outcome !== "empty" || finalizationAttempt >= finalizationAttemptLimit';
const DIRECTIVE = 'Return a concise final answer using the available tool results. Say what remains incomplete when the results leave work outstanding. Do not call tools.';
const PROJECTION = `if (providerRetryAllowed && assistant.stopReason === "error" && assistant.content.length === 0 &&
    isRetryableAssistantError(assistant) && !isAuthAssistantError(assistant) &&
    !isBillingAssistantError(assistant) && !isRateLimitAssistantError(assistant)) {
  const finalizationHttpStatus = extractFailoverHttpStatus(assistant.errorMessage);
  if ([500, 502, 503, 504, 524].includes(finalizationHttpStatus) || (finalizationHttpStatus === void 0 &&
    assistant.diagnostics?.some(entry => entry.type === "provider_transport_failure" &&
      entry.details?.eventsEmitted === false && entry.details?.phase === "before_message_stream_start"))) {
    const finalizationRetryAfter = resolveRetryAfterMs(assistant.errorMessage, Date.now(), assistant.errorBody);
    if (finalizationRetryAfter === void 0 || finalizationRetryAfter <= 5000)
      throw new Error("Temporary provider failure during isolated finalization", {
        cause: { kind: "${KIND}" }
      });
  }
}`;
const catchBody = (input, logger) => `
const finalizationRetry = finalizationRetryError instanceof Error ? finalizationRetryError.cause : void 0;
if (finalizationRetry?.kind !== "${KIND}" || finalizationAttempt >= finalizationAttemptLimit ||
    !finalizationProviderRetryAllowed || ${input}.finalization.abortSignal.aborted)
  throw finalizationRetryError;
${logger}(\`settled-turn finalization retrying a temporary provider failure with tools disabled: \${describeRun()}\`);
continue;`.trim();
const retryAdmission = (input, prepared) => `if (finalizationAttempt > 1 && finalizationProviderRetryAllowed) {
  const finalizationRetryAttempt = finalizationAttempt - 1;
  const finalizationRetryDelayMs = Math.min(finalizationRetryAttempt * ${retryPolicy.delayStepMs}, ${retryPolicy.maxDelayMs});
  const finalizationRetryEvent = {
    runId: ${input}.finalization.preparedAttempt.runId,
    sessionKey: ${input}.finalization.preparedAttempt.sessionKey,
    lifecycleGeneration: ${input}.finalization.preparedAttempt.lifecycleGeneration,
    stream: "run_status"
  };
  emitAgentEvent({
    ...finalizationRetryEvent,
    data: {
      phase: "retrying",
      reason: "settled_finalization",
      retryAttempt: finalizationRetryAttempt,
      maxRetries: finalizationRetryCount,
      delayMs: finalizationRetryDelayMs
    }
  });
  await sleepWithAbort(finalizationRetryDelayMs, ${input}.finalization.abortSignal);
  assertFinalizationActive();
  const nextSummaryDelivery = await observeSourceDelivery();
  assertFinalizationActive();
  if (resolveSourceReplyDelivery(initial.attempt, nextSummaryDelivery) !== "missing") {
    ${prepared} = { ...${prepared}, replyDeliveryState: nextSummaryDelivery };
    return preserveInitial("failed");
  }
  emitAgentEvent({ ...finalizationRetryEvent, data: { phase: "starting_model" } });
}`;
const promptExpression = `finalizationAttempt > 1 ? prompt + "\\n\\n${DIRECTIVE}" : prompt`;
const canonicalBody = value => canonicalHelper(`async function boundary(){while(true){${value}}}`);

const subagentRetryAuthority = (params, harness, generation) => `
  isDelegatedReplyRetryRun(${params}, ${harness}) ? {
    lifecycleGeneration: ${generation},
    assertActive: () => {
      ${params}.abortSignal?.throwIfAborted();
      assertAgentRunLifecycleGenerationCurrent(${generation});
      assertAdmittedActive();
    }
  } : void 0`;
const subagentRetryPolicy = (input, runParams, attempt) => `
  const subagentEmptyResponseRetry = ${input}.subagentEmptyResponseRetryAuthority !== void 0 &&
    (${input}.settledToolContinuation ? ${input}.delegatedSettledToolReply !== void 0 :
      ${input}.attemptAssistant?.stopReason === "stop" &&
      ${attempt}.toolMetas.length === 0 && ${attempt}.itemLifecycle.startedCount === 0 &&
      !${input}.replayState.replayInvalid && !${input}.replayState.hadPotentialSideEffects);
  const configuredEmptyResponseRetries = resolveConfiguredReplyRetryLimit(${runParams}.config);
  const maxEmptyResponseRetries = subagentEmptyResponseRetry
    ? configuredEmptyResponseRetries : 1;
  const retryEmptyResponse = !nextReasoningOnlyRetryInstruction && nextEmptyResponseRetryInstruction &&
    retryState.emptyResponseAttempts < maxEmptyResponseRetries;`;
const subagentRetryWait = (input, runParams) => `
  if (retryEmptyResponse && subagentEmptyResponseRetry) {
    const retryAuthority = ${input}.subagentEmptyResponseRetryAuthority;
    retryAuthority.assertActive();
    const retryAttempt = retryState.emptyResponseAttempts + 1;
    const delayMs = Math.min(retryAttempt * ${retryPolicy.delayStepMs}, ${retryPolicy.maxDelayMs});
    const retryEvent = {
      runId: ${runParams}.runId,
      sessionKey: ${runParams}.sessionKey,
      lifecycleGeneration: retryAuthority.lifecycleGeneration,
      stream: "run_status"
    };
    emitAgentEvent({
      ...retryEvent,
      data: { phase: "retrying", reason: "empty_response", retryAttempt, maxRetries: maxEmptyResponseRetries, delayMs }
    });
    try {
      await sleepWithAbort(delayMs, ${runParams}.abortSignal);
    } catch (error) {
      ${runParams}.abortSignal?.throwIfAborted();
      throw error;
    }
    retryAuthority.assertActive();
    const replyDeliveryState = await ${input}.observeRetryReplyDelivery();
    retryAuthority.assertActive();
    if (replyDeliveryState === "missing") {
      emitAgentEvent({ ...retryEvent, data: { phase: "starting_model" } });
    } else {
      ${input} = { ...${input}, prepared: { ...${input}.prepared, replyDeliveryState } };
      replyRecoverySuppressed = true;
      replyRecoveryAllowed = false;
    }
  }`;
const retryResult = `return subagentEmptyResponseRetry
  ? { action: "retry", subagentEmptyResponseRetry: true } : { action: "retry" };`;
const continueRun = (resolution, budget) => `if (${resolution}.action === "retry") {
  if (${resolution}.subagentEmptyResponseRetry) ${budget}.emptyResponseRetryPending = true;
  continue;
}`;
// An approved empty reply retry uses its own limit for one dispatch. Native
// progress continuation can only refund an attempt charged to its own budget.
const budgetOwners = [
  {
    name: 'isRunRetryBudgetExhausted',
    parameters: 'budget',
    before: 'return budget.attemptsCounted >= budget.maxAttempts;',
    after: 'return !budget.emptyResponseRetryPending && budget.attemptsCounted >= budget.maxAttempts;',
  },
  {
    name: 'beginRunAttempt',
    parameters: 'budget',
    before: 'budget.attemptsDispatched += 1; budget.attemptsCounted += 1;',
    after: `budget.attemptsDispatched += 1;
  budget.currentAttemptCounted = !budget.emptyResponseRetryPending;
  budget.emptyResponseRetryPending = false;
  if (budget.currentAttemptCounted) budget.attemptsCounted += 1;`,
  },
  {
    name: 'recordRunRetry',
    parameters: 'budget, kind',
    before: 'if (kind === "progress_continuation") budget.attemptsCounted = Math.max(0, budget.attemptsCounted - 1);',
    after: 'if (kind === "progress_continuation" && budget.currentAttemptCounted) budget.attemptsCounted = Math.max(0, budget.attemptsCounted - 1);',
  },
];
const nativeBudgetOwner = (owner, body) => `function ${owner.name}(${owner.parameters}) {\n  ${body}\n}`;

function editOwner(source, owner, edit) {
  const { start, end, text } = functionRange(source, owner);
  return source.slice(0, start) + edit(text) + source.slice(end);
}

function transformSubagentEmptyResponseRetry(source) {
  const terminal = editOwner(source, TERMINAL, text => {
    const declaration = replaceUniquePattern(text, /const replyRecoverySuppressed = /u,
      'let replyRecoverySuppressed = ', 'terminal delivery suppression');
    const allowed = replaceUniquePattern(declaration, /const replyRecoveryAllowed = /u,
      'let replyRecoveryAllowed = ', 'terminal reply recovery admission');
    const retry = replaceUniquePattern(allowed,
      /if \(!nextReasoningOnlyRetryInstruction && nextEmptyResponseRetryInstruction && retryState\.emptyResponseAttempts < 1\) \{/u,
      `${subagentRetryPolicy('input', 'runParams', 'attempt')}${subagentRetryWait('input', 'runParams')}\n\tif (retryEmptyResponse && !replyRecoverySuppressed) {`,
      'empty reply retry admission');
    const result = replaceUniquePattern(retry, /(with visible-answer continuation`\);\s*)return \{ action: "retry" \};(\s*\}\s*const completedEmptyFinalization)/u,
      (_, before, after) => `${before}${retryResult}${after}`, 'empty reply retry outcome');
    const diagnostics = replaceUniquePattern(result, /retryState\.emptyResponseAttempts >= 1\) (log\$3\.warn\(`empty response retries exhausted:)/u,
      'retryState.emptyResponseAttempts >= maxEmptyResponseRetries) $1', 'empty reply retry exhaustion')
      .replaceAll('${retryState.emptyResponseAttempts}/1', '${retryState.emptyResponseAttempts}/${maxEmptyResponseRetries}');
    return replaceUniquePattern(diagnostics, /if \(beforeFinalizeRevisionReason && /u,
      'if (beforeFinalizeRevisionReason && !(retryEmptyResponse && replyRecoverySuppressed) && ',
      'finalization revision after empty reply delivery');
  });
  const loop = editOwner(terminal, RUN_LOOP, text => {
    const authority = replaceUniquePattern(text,
      /(const terminalResolution = await resolveEmbeddedRunTerminal\(\{\s*(?:toolCallRecoveryHandled,\s*)?)\.\.\.finalizedTerminal,/u,
      `$1...finalizedTerminal,\n\t\t\t\tsubagentEmptyResponseRetryAuthority: ${subagentRetryAuthority('params', 'agentHarness', 'lifecycleGeneration')},`,
      'delegated run retry authority');
    return replaceUniquePattern(authority, /if \(terminalResolution\.action === "retry"\) continue;/u,
      continueRun('terminalResolution', 'runRetryBudget'), 'delegated empty reply native attempt reservation');
  });
  return budgetOwners.reduce((value, owner) => editOwner(value, owner.name, text => {
    if (canonicalHelper(text) !== canonicalHelper(nativeBudgetOwner(owner, owner.before)))
      throw new Error(`${owner.name}: native retry accounting changed`);
    return nativeBudgetOwner(owner, owner.after);
  }), loop);
}

function verifySubagentEmptyResponseRetry(source) {
  for (const [name, expected] of [
    ['resolveConfiguredReplyRetryLimit', configuredReplyRetryLimit],
    ['isDelegatedReplyRetryRun', delegatedReplyRetryRun],
  ]) {
    if (canonicalHelper(functionRange(source, name).text) !== canonicalHelper(expected))
      throw new Error(`${name}: delegated empty reply policy changed`);
  }
  const terminal = parse(functionRange(source, TERMINAL).text);
  const terminalOwner = terminal.statements[0];
  const terminalBody = terminalOwner.body.statements;
  const bindings = terminalBody[0].declarationList.declarations[0].name.elements;
  const binding = name => one(bindings.filter(node => (node.propertyName ?? node.name).getText(terminal) === name),
    `terminal ${name} binding`).name.getText(terminal);
  const terminalInput = terminalOwner.parameters[0].name.getText(terminal);
  const wait = one(terminalBody.filter(node => ts.isIfStatement(node) &&
    same(node.expression.getText(terminal), 'retryEmptyResponse && subagentEmptyResponseRetry')),
  'delegated empty reply retry wait');
  const waitIndex = terminalBody.indexOf(wait);
  const policy = terminalBody.slice(waitIndex - 4, waitIndex).map(node => node.getText(terminal)).join('\n');
  const retry = terminalBody[waitIndex + 1];
  if (canonicalBody(policy) !== canonicalBody(subagentRetryPolicy(terminalInput, binding('runParams'), binding('attempt'))) ||
      canonicalBody(wait.getText(terminal)) !== canonicalBody(subagentRetryWait(terminalInput, binding('runParams'))) ||
      !ts.isIfStatement(retry) || !same(retry.expression.getText(terminal), 'retryEmptyResponse && !replyRecoverySuppressed') ||
      !ts.isBlock(retry.thenStatement) ||
      canonicalBody(retry.thenStatement.statements.at(-1).getText(terminal)) !== canonicalBody(retryResult))
    throw new Error('delegated empty reply retry policy, delivery custody or retry result changed');

  const loop = parse(functionRange(source, RUN_LOOP).text);
  const resolve = one(collect(loop, node => ts.isCallExpression(node) && node.expression.getText(loop) === TERMINAL),
    'native terminal resolution');
  const property = name => one(resolve.arguments[0].properties.filter(node => ts.isPropertyAssignment(node) &&
    node.name.getText(loop) === name), `native terminal ${name}`).initializer;
  const authority = property('subagentEmptyResponseRetryAuthority');
  const params = property('runParams').getText(loop);
  const harness = property('agentHarnessId').expression.getText(loop);
  const generation = one(collect(loop.statements[0].body.statements[1], node => ts.isBindingElement(node) &&
    (node.propertyName ?? node.name).getText(loop) === 'lifecycleGeneration'), 'native run lifecycle generation');
  const resolution = resolve.parent.parent;
  const dispatch = one(collect(loop, node => ts.isVariableDeclaration(node) && node.initializer &&
    ts.isCallExpression(node.initializer) && node.initializer.expression.getText(loop) === 'createRunRetryBudget'),
  'native run retry budget');
  const resolveStatement = resolution.parent.parent;
  const next = resolveStatement.parent.statements[resolveStatement.parent.statements.indexOf(resolveStatement) + 1];
  if (!same(authority.getText(loop), subagentRetryAuthority(params, harness, generation.name.getText(loop)).trim()) ||
      canonicalBody(next.getText(loop)) !== canonicalBody(continueRun(resolution.name.getText(loop), dispatch.name.getText(loop))))
    throw new Error('delegated empty reply retry authority or native attempt reservation changed');
  for (const owner of budgetOwners) {
    if (canonicalHelper(functionRange(source, owner.name).text) !== canonicalHelper(nativeBudgetOwner(owner, owner.after)))
      throw new Error(`${owner.name}: delegated empty reply retry accounting changed`);
  }
}

function verifyDelegatedReplyUserEntry(source) {
  if (canonicalHelper(functionRange(source, 'readDelegatedReplyUserEntryId').text) !== canonicalHelper(delegatedReplyUserEntry))
    throw new Error('delegated reply input must come from the native transcript branch');
  const tree = parse(functionRange(source, ATTEMPT_RESULT).text);
  const body = tree.statements[0].body.statements;
  const attempt = one(collect(body[0], node => ts.isBindingElement(node) &&
    (node.propertyName ?? node.name).getText(tree) === 'attempt'), 'native attempt binding').name.getText(tree);
  const runtime = one(collect(body[1], node => ts.isBindingElement(node) &&
    (node.propertyName ?? node.name).getText(tree) === 'sessionRuntime'), 'native session runtime binding').name.getText(tree);
  const assistant = one(collect(tree, node => ts.isVariableDeclaration(node) &&
    node.initializer && ts.isPropertyAccessExpression(node.initializer) &&
    node.initializer.name.text === 'currentAttemptAssistant'), 'current native assistant').name.getText(tree);
  const receipt = one(collect(tree, node => (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    node.name.getText(tree) === 'delegatedReplyUserEntryId'), 'delegated reply input entry');
  if (!ts.isPropertyAssignment(receipt) ||
      !same(receipt.initializer.getText(tree), delegatedReplyUserEntryValue(attempt, runtime, assistant)))
    throw new Error('delegated reply input entry is detached from the current attempt');
}

function scoped(source, kind) {
  const range = functionRange(source, OWNER[kind]);
  const tree = parse(range.text);
  return { ...range, tree, fn: tree.statements[0] };
}

function transformDelegatedReplyUserEntry(source) {
  return delegatedReplyUserEntry + '\n' + editOwner(source, ATTEMPT_RESULT, text => replaceUniquePattern(text,
    /const result = \{\s*\.\.\.state,/u,
    `$&\n\t\tdelegatedReplyUserEntryId: ${delegatedReplyUserEntryValue('attempt', 'sessionRuntime', 'terminalAssistant')},`,
    'native delegated reply input entry'));
}

function harnessCall(tree) {
  return one(collect(tree, node => ts.isReturnStatement(node) && node.expression &&
    ts.isCallExpression(node.expression) && node.expression.expression.getText(tree) === OWNER.projection),
  'built-in isolated finalization projection').expression;
}

function loopNodes(tree) {
  const dispatch = one(collect(tree, node => ts.isCallExpression(node) &&
    node.expression.getText(tree) === 'runPreparedSettledTurnFinalization'), 'isolated finalization dispatch');
  const statement = dispatch.parent.parent.parent;
  if (!ts.isAwaitExpression(dispatch.parent) || !ts.isExpressionStatement(statement))
    throw new Error('isolated finalization assignment changed');
  const prompt = one(dispatch.arguments[0].properties.filter(property =>
    property.name?.getText(tree) === 'prompt'), 'isolated finalization prompt');
  const log = one(collect(tree, node => ts.isCallExpression(node) &&
    node.arguments[0]?.getText(tree).startsWith('`settled post-tool turn lacked a final answer:')),
  'isolated finalization logger');
  const prepared = one(collect(tree, node => ts.isVariableDeclaration(node) &&
    (node.parent.flags & ts.NodeFlags.Let) !== 0 && node.initializer &&
    ts.isCallExpression(node.initializer) &&
    node.initializer.expression.getText(tree) === 'prepareEmbeddedRunTerminal'), 'isolated finalization reply projection');
  return { statement, prompt, logger: log.expression.getText(tree), prepared: prepared.name.getText(tree) };
}

function verifyCurrent(source, kind, raw = false) {
  if (raw && IMPORTS[kind].some(entry => source.split(entry).length !== 2))
    throw new Error(`isolated finalization ${kind} imports changed`);
  const { tree, fn } = scoped(source, kind);
  if (kind === 'projection') {
    const branch = one(fn.body.statements.filter(statement => ts.isIfStatement(statement) &&
      statement.expression.getText(tree).includes('providerRetryAllowed')), 'typed finalization provider evidence');
    const finalProjection = fn.body.statements.at(-1);
    if (fn.parameters[1]?.getText(tree) !== 'providerRetryAllowed = false' ||
      canonicalBody(branch.getText(tree)) !== canonicalBody(PROJECTION) ||
      fn.body.statements.at(-2) !== branch || !ts.isReturnStatement(finalProjection) ||
      !finalProjection.expression.getText(tree).startsWith('assertSettledTurnFinalizationResult('))
      throw new Error('isolated finalization provider evidence changed');
  } else if (kind === 'harness') {
    const call = harnessCall(tree);
    if (call.arguments.length !== 2 || call.arguments[1].kind !== ts.SyntaxKind.TrueKeyword)
      throw new Error('built-in finalization provider evidence is not enabled');
    verifyDelegatedReplyUserEntry(source);
  } else {
    const { statement, prompt, logger, prepared } = loopNodes(tree);
    const wrapper = statement.parent.parent;
    const input = fn.parameters[0].name.getText(tree);
    const eligible = one(collect(tree, node => ts.isVariableDeclaration(node) &&
      node.name.getText(tree) === 'finalizationProviderRetryAllowed'), 'isolated finalization retry eligibility');
    const limit = one(collect(tree, node => ts.isVariableDeclaration(node) &&
      node.name.getText(tree) === 'finalizationAttemptLimit'), 'isolated finalization attempt limit');
    const configuredCount = one(collect(tree, node => ts.isVariableDeclaration(node) &&
      node.name.getText(tree) === 'finalizationRetryCount'), 'configured isolated finalization retries');
    const counter = one(collect(tree, node => ts.isVariableDeclaration(node) &&
      node.name.getText(tree) === 'finalizationAttempt'), 'isolated finalization attempt counter');
    const emptyExit = one(collect(tree, node => ts.isIfStatement(node) && ts.isBreakStatement(node.thenStatement) &&
      node.expression.getText(tree).includes('finalization.outcome !== "empty"')), 'isolated finalization empty exit');
    if (!ts.isTryStatement(wrapper) || wrapper.tryBlock.statements.length !== 1 || !wrapper.catchClause ||
      !ts.isBlock(wrapper.parent) || !ts.isForStatement(wrapper.parent.parent) ||
      !same(counter.initializer?.getText(tree), '0') || counter.parent.parent.parent !== wrapper.parent.parent.parent ||
      wrapper.parent.statements[3] !== wrapper ||
      !same(wrapper.parent.statements[0]?.getText(tree), 'finalizationAttempt += 1;') ||
      !same(wrapper.parent.statements[1]?.getText(tree), 'assertFinalizationActive();') ||
      canonicalBody(wrapper.parent.statements[2]?.getText(tree) ?? '') !== canonicalBody(retryAdmission(input, prepared)) ||
      wrapper.catchClause.variableDeclaration.name.getText(tree) !== 'finalizationRetryError' ||
      canonicalBody(wrapper.catchClause.block.statements.map(statement => statement.getText(tree)).join('\n')) !==
        canonicalBody(catchBody(input, logger)) ||
      !same(eligible.initializer?.getText(tree), retryEligible(input)) ||
      !same(configuredCount.initializer?.getText(tree), finalizationRetryCount(input)) ||
      !same(limit.initializer?.getText(tree), attemptLimit) ||
      !same(emptyExit.expression.getText(tree), emptyLoopCondition) ||
      !ts.isPropertyAssignment(prompt) || !same(prompt.initializer.getText(tree), promptExpression))
      throw new Error('isolated finalization retry owner changed');
    const preserveInitial = one(collect(tree, node => ts.isVariableDeclaration(node) &&
      node.name.getText(tree) === 'preserveInitial'), 'original reply observation');
    const observer = one(preserveInitial.initializer.body.expression.properties.filter(node => ts.isPropertyAssignment(node) &&
      node.name.getText(tree) === 'observeRetryReplyDelivery'), 'delegated retry reply observation');
    if (!same(observer.initializer.getText(tree), 'async () => resolveSourceReplyDelivery(initial.attempt, await observeSourceDelivery())'))
      throw new Error('delegated empty reply retry must reuse the native delivery observer');
    verifySubagentEmptyResponseRetry(source);
  }
}

function transform(source, kind) {
  if (kind === 'projection' ? source.includes(KIND) :
      kind === 'loop' ? source.includes(KIND) : source.includes('projectSettledTurnFinalizationAttemptResult(result, true)')) {
    verifyCurrent(source, kind, true);
    return source;
  }
  const { start, end, text, tree, fn } = scoped(source, kind);
  let next;
  if (kind === 'projection') {
    next = replaceUniquePattern(text, /function projectSettledTurnFinalizationAttemptResult\(result\) \{/u,
      'function projectSettledTurnFinalizationAttemptResult(result, providerRetryAllowed = false) {', 'finalization evidence signature');
    next = replaceUniquePattern(next, /return assertSettledTurnFinalizationResult\(\{/u,
      `${PROJECTION}\n\treturn assertSettledTurnFinalizationResult({`, 'finalization evidence before projection');
  } else if (kind === 'harness') {
    const call = harnessCall(tree);
    if (call.arguments.length !== 1 || call.arguments[0].getText(tree) !== 'result')
      throw new Error('built-in finalization result changed');
    next = text.slice(0, call.arguments.end) + ', true' + text.slice(call.arguments.end);
  } else {
    const { statement, prompt, logger, prepared } = loopNodes(tree);
    if (!ts.isShorthandPropertyAssignment(prompt) || !ts.isBlock(statement.parent) ||
      !ts.isForStatement(statement.parent.parent))
      throw new Error('isolated finalization loop changed');
    const assignment = statement.getText(tree);
    const promptOffset = prompt.getStart(tree) - statement.getStart(tree);
    const withPrompt = assignment.slice(0, promptOffset) + `prompt: ${promptExpression}` +
      assignment.slice(promptOffset + prompt.getWidth(tree));
    const input = fn.parameters[0].name.getText(tree);
    const wrapped = `${retryAdmission(input, prepared)}\ntry {\n${withPrompt}\n} catch (finalizationRetryError) {\n${catchBody(input, logger)}\n}`;
    next = text.slice(0, statement.getStart(tree)) + wrapped + text.slice(statement.end);
    next = replaceUniquePattern(next, /(const preserveInitial = \(finalizationOutcome\) => \(\{\s*\.\.\.initial,)/u,
      '$1\n\t\tobserveRetryReplyDelivery: async () => resolveSourceReplyDelivery(initial.attempt, await observeSourceDelivery()),',
      'delegated retry reply observation');
    next = replaceUniquePattern(next, /const terminalFailed = classifyAgentRunTerminalOutcome\(initial\.terminalState\.outcome\) === "failure";/u,
      `$&\n\tconst finalizationProviderRetryAllowed = ${retryEligible(input)};\n\tconst finalizationRetryCount = ${finalizationRetryCount(input)};\n\tconst finalizationAttemptLimit = ${attemptLimit};`,
      'built-in finalization attempt limit');
    next = replaceUniquePattern(next, /finalization\.outcome !== "empty" \|\| finalizationAttempt >= MAX_EMPTY_SETTLED_FINALIZATION_ATTEMPTS/u,
      emptyLoopCondition, 'isolated empty finalization attempt limit');
    next = replaceUniquePattern(next, /\$\{finalizationAttempt\}\/1 with tools disabled/u,
      '${finalizationAttempt}/${finalizationRetryCount} with tools disabled', 'isolated finalization retry diagnostic');
    next = replaceUniquePattern(next, /attempts=\$\{finalizationAttempt\}\/\$\{MAX_EMPTY_SETTLED_FINALIZATION_ATTEMPTS\}/u,
      'attempts=${finalizationAttempt}/${finalizationAttemptLimit}', 'isolated finalization exhaustion diagnostic');
  }
  const edited = source.slice(0, start) + next + source.slice(end);
  let result;
  if (kind === 'loop') {
    result = [...IMPORTS.loop, configuredReplyRetryLimit, delegatedReplyRetryRun, transformSubagentEmptyResponseRetry(edited)].join('\n');
  } else if (kind === 'harness') {
    result = transformDelegatedReplyUserEntry(edited);
  } else {
    result = [...IMPORTS[kind], edited].join('\n');
  }
  verifyCurrent(result, kind, true);
  return result;
}

function verifyPatch(root) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle) ? readRuntimeTextFile(bundle) : null;
  for (const [kind, name] of Object.entries(TARGETS)) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) verifyCurrent(readRuntimeTextFile(file), kind, true);
    else if (!bundled) throw new Error(`missing isolated finalization owner: ${name}`);
    if (bundled) verifyCurrent(bundled, kind);
  }
}

function applyPatch(root) {
  if (fs.existsSync(path.join(root, 'gateway-bundle.mjs'))) {
    verifyPatch(root);
    return [];
  }
  const changes = Object.entries(TARGETS).map(([kind, name]) => {
    const file = path.join(root, name);
    const source = readRuntimeTextFile(file);
    return { name, file, source, next: transform(source, kind) };
  });
  if (changes.some(({ source, next }) => source === next) && changes.some(({ source, next }) => source !== next))
    throw new Error('partial settled finalization provider retry; rebuild from pristine');
  return changes.filter(({ file, source, next }) => writeIfChanged(file, source, next)).map(({ name }) => name);
}

module.exports = { applyPatch, verifyPatch, __testing: { TARGETS, OWNER, TERMINAL, RUN_LOOP,
  transform, verifyCurrent, transformDelegatedReplyUserEntry } };
