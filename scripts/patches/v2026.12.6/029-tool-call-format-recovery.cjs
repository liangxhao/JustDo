'use strict';

// Capability: bounded continuation after an atomic, completed pre-dispatch rejection.
// Target: locked openclaw@2026.12.6 Completions producer, native loop and run owners.
// Scope: initial native model candidate, current transcript, three added requests.
// Safety: whole-batch zero dispatch, same native loop, existing writer and abort fences.
// Remove when: upstream provides the same producer proof and exclusive continuation.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const {
  assertCurrentPatchContract,
  findFilesContaining,
  readRuntimeTextFile,
  writeIfChanged,
  nativeSupportModule,
  nativeSupportImport,
  isGatewayBundlePath,
  findMatchingDelimiter,
} = require('./_patch-utils.js');
const {
  canonicalHelper,
  nodes,
  parseNativeSource: parse,
  oneNativeNode: one,
  extractNativeFunction,
  editNativeSource: edit,
  verifyNativeSupportBindings,
} = require('../../openclaw/native-support-contract.cjs');
const {
  resolveNativeProviderTransportArtifact,
} = require('../../openclaw/verify-openclaw-pristine-contracts.cjs');

// The capability has one patch entry. These private transforms only connect
// audited native owners; facts and retry policy remain in Runtime Services.
const DIAGNOSTIC_TYPE = 'tool_call_pre_dispatch_rejection';
const ERROR_CODE = 'malformed_tool_call_arguments';
const extractFunction = (source, name) =>
  extractNativeFunction(source, name, findMatchingDelimiter, true);
const properties = (object, key) => object.properties.filter(node => node.name?.getText() === key);
const assignments = (root, owner, key) =>
  nodes(
    root,
    node =>
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.expression.getText() === owner &&
      node.left.name.text === key,
  );
function equivalent(actual, expected, parameters, label) {
  const wrap = body => `function evidence(${parameters.join(',')}) {return (${body});}`;
  if (canonicalHelper(wrap(actual)) !== canonicalHelper(wrap(expected)))
    throw new Error(`${label}: historical or partial recovery producer`);
}
function finalizerPlan({ fn, ast, body }) {
  if (fn.parameters.length !== 2) throw new Error('Tool finalizer parameters changed');
  const [output, options] = fn.parameters.map(node => node.name.getText(ast));
  const reject = one(
    nodes(
      fn,
      node =>
        ts.isArrowFunction(node) &&
        ts.isBlock(node.body) &&
        assignments(node.body, output, 'stopReason').some(
          set => ts.isStringLiteralLike(set.right) && set.right.text === 'error',
        ),
    ),
    'tool rejection',
  );
  const parse = one(
    nodes(
      fn,
      node =>
        ts.isCallExpression(node) &&
        /^finalizeTerminalToolCallArguments(?:\$\d+|\d+)?$/.test(node.expression.getText(ast)),
    ),
    'atomic argument validation',
  );
  const confirmed = one(
    nodes(
      fn,
      node =>
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'onConfirmedToolCall',
    ),
    'confirmed callback',
  );
  const catches = nodes(fn, ts.isCatchClause);
  if (
    parse.getStart(ast) >= confirmed.getStart(ast) ||
    catches.length !== 1 ||
    parse.getStart(ast) >= catches[0].getStart(ast) ||
    confirmed.getStart(ast) <= catches[0].end
  )
    throw new Error('Atomic validation no longer precedes every confirmed callback');
  const batch = parse.arguments[0].getText(ast);
  const validate = parse.expression.getText(ast);
  const failure = catches[0];
  const name = reject.parent.name.getText(ast);
  const calls = nodes(fn, node => callNamed(node, name));
  const shapeRejected = one(
    calls.filter(node => node.getStart(ast) < failure.getStart(ast)),
    'invalid tool-call shape rejection',
  );
  const argumentRejected = one(
    calls.filter(node => node.getStart(ast) > failure.getStart(ast) && node.end < failure.end),
    'native parser rejection',
  );
  const nativeError = failure.variableDeclaration?.name.getText(ast) ?? 'toolCallRecoveryError';
  const parserProof = `${nativeError}?.errorCode === ${JSON.stringify(ERROR_CODE)}`;
  const feedbackName =
    nodes(reject.body, node => callNamed(node, 'projectToolCallRecoveryRejectionFeedback')).map(
      node => node.expression.getText(ast),
    )[0] ?? 'projectToolCallRecoveryRejectionFeedback';
  const receipt = `if (toolCallRecoveryInvalid && ${options}.terminalStreamComplete === true) {
    const firstCall = ${batch}[0];
    if (${options}.plainUnphasedText && ${options}.nativeToolBlocks?.has(firstCall) && ${output}.endTurn !== true &&
      (${output}.phase === undefined || ${output}.phase === "commentary")) {
      for (const block of ${output}.content) {
        if (block === firstCall) break;
        if (block.type === "text" && block.textSignature === undefined && block.phase === undefined)
          block.textSignature = JSON.stringify({ v: 1, id: ${options}.makeCommentaryId(), phase: "commentary" });
      }
    }
    ${output}.errorCode = ${JSON.stringify(ERROR_CODE)};
    ${output}.diagnostics = [...(${output}.diagnostics ?? []), {
      type: ${JSON.stringify(DIAGNOSTIC_TYPE)}, timestamp: Date.now(), details: {
        batchRejected: true, streamComplete: true, dispatchCount: 0,
        feedback: ${feedbackName}(${batch}.map(call => ({ name: call.name, partialArgs: call.partialJson })), ${validate})
      }
    }];
  }`;
  if (body.includes('toolCallRecoveryInvalid')) {
    const current = one(
      reject.body.statements.filter(node => ts.isIfStatement(node)),
      'rejection receipt',
    );
    equivalent(
      `() => {${current.getText(ast)}}`,
      `() => {${receipt}}`,
      [output, options],
      'atomic rejection receipt',
    );
    if (
      reject.parameters.length !== 1 ||
      reject.parameters[0].name.getText(ast) !== 'toolCallRecoveryInvalid' ||
      shapeRejected.arguments[0]?.getText(ast) !== 'true' ||
      argumentRejected.arguments[0]?.getText(ast) !== parserProof ||
      !failure.variableDeclaration
    )
      throw new Error('Partial native format rejection proof.');
    return { current: true };
  }
  if (
    reject.parameters.length ||
    shapeRejected.arguments.length ||
    argumentRejected.arguments.length ||
    failure.variableDeclaration ||
    body.includes(DIAGNOSTIC_TYPE)
  )
    throw new Error('Native tool rejection topology changed.');
  return {
    current: false,
    changes: [
      { start: reject.parameters.pos, end: reject.parameters.pos, text: 'toolCallRecoveryInvalid' },
      { start: reject.body.statements.pos, end: reject.body.statements.pos, text: '\n' + receipt },
      { start: shapeRejected.arguments.pos, end: shapeRejected.arguments.pos, text: 'true' },
      {
        start: argumentRejected.arguments.pos,
        end: argumentRejected.arguments.pos,
        text: parserProof,
      },
      {
        start: failure.getStart(ast) + 'catch'.length,
        end: failure.getStart(ast) + 'catch'.length,
        text: ` (${nativeError})`,
      },
    ],
  };
}
function streamPlan({ fn, ast, body }) {
  const invoke = one(
    nodes(fn, node => callNamed(node, 'finalizeOpenAICompletionsToolCalls')),
    'stream finalizer',
  );
  const object = invoke.arguments[1];
  if (!object || !ts.isObjectLiteralExpression(object))
    throw new Error('Stream finalizer options changed');
  const promotion = one(
    properties(object, 'allowSilentToolCallPromotion'),
    'silent promotion',
  ).initializer;
  const finish = one(
    nodes(
      promotion,
      node =>
        ts.isBinaryExpression(node) &&
        ts.isIdentifier(node.left) &&
        ts.isStringLiteralLike(node.right) && node.right.text === 'stop',
    ),
    'native finish reason',
  ).left.getText(ast);
  const stream = fn.parameters[4]?.name.getText(ast);
  const options = one(
    fn.body.statements.filter(
      node =>
        ts.isIfStatement(node) &&
        node.thenStatement.getText(ast).includes('Stream ended without finish_reason'),
    ),
    'native completed stream guard',
  );
  const direct = /^!.*?&&\s*\(([\w$]+)\s*\|\|/.exec(options.expression.getText(ast))?.[1];
  const contentRead = one(
    nodes(fn, node => callNamed(node, 'readOpenAICompletionsContentDeltas')),
    'native refusal-aware content',
  );
  const choice = contentRead.arguments[0].getText(ast);
  const normalized = choice.slice(0, -'.content'.length);
  const deltas = contentRead.parent.name.getText(ast);
  const maps = one(
    nodes(
      fn,
      node =>
        ts.isVariableDeclaration(node) && /^toolCallBlocksByIndex\d*$/.test(node.name.getText(ast)),
    ),
    'native tool block owner',
  );
  const ids = one(
    nodes(
      fn,
      node =>
        ts.isVariableDeclaration(node) && /^toolCallBlocksById\d*$/.test(node.name.getText(ast)),
    ),
    'native tool ID owner',
  );
  const uuid = one(
    [
      ...new Set(
        nodes(fn, node => callNamed(node, 'randomUUID')).map(node => node.expression.getText(ast)),
      ),
    ],
    'native stream identity',
  );
  if (!direct || !stream || !choice.endsWith('.content'))
    throw new Error('Native completed and refusal-aware stream custody changed');
  const state = 'const toolCallRecoveryStreamState = { refused: false, plainUnphasedText: true };';
  const track =
    'toolCallRecoveryStreamState.refused ||= ' +
    deltas +
    '.some(delta => delta.kind === "text" && delta.source === "refusal");\n' +
    'toolCallRecoveryStreamState.plainUnphasedText &&= ' +
    normalized +
    '.phase === undefined && (' +
    choice +
    ' == null || typeof ' +
    choice +
    ' === "string");';
  const facts = {
    terminalStreamComplete:
      stream +
      '?.toolCallRecoveryAllowed === true && !toolCallRecoveryStreamState.refused && (' +
      finish +
      ' === "toolUse" || ' +
      finish +
      ' === "stop" || !' +
      direct +
      ' && !' +
      finish +
      ' && ' +
      stream +
      '?.sawStreamDONE?.() === true)',
    plainUnphasedText: 'toolCallRecoveryStreamState.plainUnphasedText',
    nativeToolBlocks:
      'new Set([...' +
      maps.name.getText(ast) +
      '.values(), ...' +
      ids.name.getText(ast) +
      '.values()])',
    makeCommentaryId: uuid,
  };
  const existing = Object.keys(facts).map(key => properties(object, key));
  const guarded = body.includes('toolCallRecoveryStreamState');
  if (guarded) {
    for (const [index, [key, value]] of Object.entries(Object.entries(facts))) {
      equivalent(one(existing[index], key).initializer.getText(ast), value, [finish, stream], key);
    }
    const canFind = snippet => {
      const prefix = snippet.split(/\s*[=&|]+\s*/)[0];
      return nodes(
        fn,
        node =>
          ts.isStatement(node) &&
          node.getText(ast).startsWith(prefix) &&
          canonicalHelper('function evidence(){' + node.getText(ast) + '}') ===
            canonicalHelper('function evidence(){' + snippet + '}'),
      );
    };
    one(canFind(state), 'stream recovery state');
    for (const fragment of track.split('\n')) one(canFind(fragment), 'stream recovery observation');
    return { current: true };
  }
  if (existing.some(items => items.length)) throw new Error('Partial complete-stream evidence');
  return {
    current: false,
    changes: [
      {
        start: statement(maps).getStart(ast),
        end: statement(maps).getStart(ast),
        text: state + '\n',
      },
      { start: statement(contentRead).end, end: statement(contentRead).end, text: '\n' + track },
      {
        start: object.properties.pos,
        end: object.properties.pos,
        text:
          '\n' +
          Object.entries(facts)
            .map(([key, value]) => key + ': ' + value + ',')
            .join('\n'),
      },
    ],
  };
}

function validateCandidateFlow({ fn, ast }) {
  const callback = one(
    nodes(fn, node => ts.isPropertyAssignment(node) && node.name.getText() === 'runCandidate'),
    'native candidate callback',
  ).initializer;
  if (
    !ts.isArrowFunction(callback) ||
    callback.parameters.length !== 3 ||
    !ts.isIdentifier(callback.parameters[2].name)
  )
    throw new Error('Native candidate callback arguments changed');
  const options = callback.parameters[2].name.getText();
  const origin = call(callback.body, 'bindReplyFallbackSteeringRoute').arguments[0];
  const provenance = one(properties(origin, 'provenance'), 'native routing owner');
  if (provenance.initializer.getText(ast) !== options + '.modelRoutingProvenance')
    throw new Error('Native candidate does not have an authoritative routing provenance');
  const input = call(callback.body, 'runEmbeddedFallbackCandidate').arguments[0];
  return appendCandidateProvenance(input, options, ast);
}

function candidatePlan({ fn, ast }) {
  const origin = call(fn, 'buildFallbackCandidateTurnParams');
  const input = one(fn.parameters, 'embedded candidate input').name.getText(ast);
  if (
    !ts.isSpreadAssignment(origin.parent) ||
    !ts.isObjectLiteralExpression(origin.parent.parent) ||
    origin.arguments.length !== 1 ||
    origin.arguments[0].getText(ast) !== input
  )
    throw new Error('Candidate routing source changed');
  return appendCandidateProvenance(origin.parent.parent, input, ast);
}

function appendCandidateProvenance(object, owner, ast) {
  if (!ts.isObjectLiteralExpression(object)) throw new Error('Candidate parameters changed');
  const existing = properties(object, 'modelRoutingProvenance');
  const value = owner + '.modelRoutingProvenance';
  if (existing.length) {
    const current = one(existing, 'native candidate provenance');
    if (
      !ts.isPropertyAssignment(current) ||
      current !== object.properties.at(-1) ||
      current.initializer.getText(ast) !== value
    )
      throw new Error('Partial candidate routing provenance.');
    return { current: true };
  }
  const comma = object.properties.length && !object.properties.hasTrailingComma ? ',' : '';
  return {
    current: false,
    at: object.properties.end,
    text: comma + 'modelRoutingProvenance:' + value + ',',
  };
}

function transformParts(source, file, names, plan, options) {
  const parts = names.map(name => extractFunction(source, name));
  if (parts.every(part => !part)) return source;
  if (parts.some(part => !part)) throw new Error(`${file}: partial recovery producer topology`);
  const plans = parts.map(plan);
  if (plans.every(item => item.current)) return source;
  if (plans.some(item => item.current))
    throw new Error(`${file}: historical or partial recovery producer`);
  if (options.verifyOnly) throw new Error(`${file}: recovery producer is not applied`);
  return edit(
    source,
    parts.flatMap((part, index) =>
      (
        plans[index].changes ?? [
          { start: plans[index].at, end: plans[index].at, text: plans[index].text },
        ]
      ).map(change => ({
        ...change,
        start: part.start + change.start,
        end: part.start + change.end,
      })),
    ),
  );
}
function transportPlan({ fn, ast, body }) {
  const stream = one(nodes(fn, node => callNamed(node, 'processCompletionsStream')), 'transport stream');
  const options = stream.arguments[4];
  const sink = stream.arguments[3];
  if (stream.arguments.length !== 5 || !ts.isObjectLiteralExpression(options) ||
      !ts.isConditionalExpression(sink) || !ts.isIdentifier(sink.condition))
    throw new Error('Completions stream custody changed');

  const discard = sink.condition.getText(ast);
  const assignment = one(nodes(fn, node =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    node.left.getText(ast) === discard), 'native candidate discard');
  const response = stream.arguments[0];
  if (!ts.isBinaryExpression(response) ||
      response.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken ||
      !ts.isPropertyAccessExpression(response.left) ||
      !ts.isIdentifier(response.left.expression) || response.left.name.text !== 'stream' ||
      assignment.end >= stream.getStart(ast))
    throw new Error('Completions buffered candidate proof changed');
  const buffered = response.left.expression.getText(ast);
  equivalent(assignment.right.getText(ast),
    'Boolean(' + buffered + '?.bounded && (' + buffered + '.failed || ' + buffered + '.finishReason === "length"))',
    [buffered], 'discarded candidate owner');

  const signal = one(properties(options, 'signal'), 'provider stream signal').initializer;
  if (!ts.isConditionalExpression(signal) || signal.condition.getText(ast) !== discard ||
      signal.whenTrue.getText(ast) !== 'void 0')
    throw new Error('Discarded candidate signal ownership changed');
  equivalent(sink.whenTrue.getText(ast), '{ push() {} }', [], 'discarded candidate event sink');

  const existing = properties(options, 'toolCallRecoveryAllowed');
  if (existing.length) {
    const admitted = one(existing, 'exact transport recovery owner');
    if (!ts.isPropertyAssignment(admitted) || admitted !== options.properties.at(-1))
      throw new Error('Transport recovery authority can be overwritten');
    equivalent(admitted.initializer.getText(ast), '!' + discard, [discard], 'transport recovery owner');
    return { current: true };
  }
  if (body.includes('toolCallRecoveryAllowed')) throw new Error('Partial transport recovery owner');
  const comma = options.properties.hasTrailingComma ? '' : ',';
  return { current: false, at: options.properties.end, text: comma + ' toolCallRecoveryAllowed: !' + discard };
}

const producerNames = ['finalizeOpenAICompletionsToolCalls', 'processCompletionsStream', 'streamOpenAICompletionsRequest'];
const producerPlans = [finalizerPlan, streamPlan, transportPlan];
const transformProducer = (source, file, options = {}) =>
  transformParts(source, file, producerNames, (part, index) => producerPlans[index](part), options);
function transformCandidate(source, file, options = {}) {
  const parts = ['runAgentFallbackCandidates', 'runEmbeddedFallbackCandidate'].map(name =>
    extractFunction(source, name),
  );
  if (parts.every(part => !part)) return source;
  if (parts.some(part => !part)) throw new Error(`${file}: partial native candidate topology`);
  const plans = [validateCandidateFlow(parts[0]), candidatePlan(parts[1])];
  if (plans.every(item => item.current)) return source;
  if (plans.some(item => item.current))
    throw new Error(`${file}: partial native candidate provenance`);
  if (options.verifyOnly) throw new Error(`${file}: candidate provenance is not applied`);
  return edit(
    source,
    parts.map((part, index) => ({
      start: part.start + plans[index].at,
      end: part.start + plans[index].at,
      text: plans[index].text,
    })),
  );
}

const CONTRACT = 'TOOL_CALL_FORMAT_RECOVERY_V2026_12_6';
const NATIVE_REFERENCES = [
  'emitAgentEvent',
  'emitDiagnosticsTimelineEvent',
  'recordModelFallbackStop',
  'isRunRetryBudgetExhausted',
  'recordRunRetry',
  'beginRunAttempt',
];
const callNamed = (node, name) =>
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  new RegExp(`^${name}(?:\\$\\d+|\\d+)?$`).test(node.expression.text);
const select = (root, predicate, label) => one(nodes(root, predicate), label);
const call = (root, name) => select(root, node => callNamed(node, name), name);
const statement = node => {
  while (node && !ts.isStatement(node)) node = node.parent;
  if (!node) throw new Error('Recovery statement owner changed');
  return node;
};

// 10.4 ships one unminified owner. Audit its local bindings instead of adapting
// renamed historical workers; global esbuild aliases are resolved separately.
function transformLoop(source, native) {
  const ast = parse(source);
  const fn = one(ast.statements.filter(ts.isFunctionDeclaration), 'runner');
  const input = fn.parameters[1].name.getText();
  const run = one(
    nodes(
      fn,
      node =>
        ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === 'runParams',
    ),
    'run parameters',
  ).name.getText();
  const capture = name =>
    one(
      nodes(
        fn,
        node => ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === name,
      ),
      name,
    ).name.getText();
  const effective = capture('effectiveModel');
  const pluginTransport = capture('pluginHarnessOwnsTransport');
  const budget = call(fn, 'createRunRetryBudget');
  const budgetName = budget.parent.name.getText();
  const active = call(fn, 'resolveAdmittedRunActiveAssertion').parent.name.getText();
  const runOptions = one(
    nodes(
      fn,
      node =>
        ts.isPropertyAssignment(node) &&
        node.name.getText() === 'runParams' &&
        ts.isObjectLiteralExpression(node.initializer) &&
        properties(node.initializer, 'onContextAccountingEvent').length === 1,
    ),
    'native attempt input',
  ).initializer;
  const initial =
    '(' +
    run +
    '.modelRoutingProvenance?.stage === "initial" && ' +
    run +
    '.modelRoutingProvenance?.selectionChanged !== true && !' +
    pluginTransport +
    ' && ' +
    effective +
    '.api === "openai-completions")';
  const session = input + '.laneController';
  const terminalDelivery = run + '.replyOperation?.sourceReplyDelivered === true';
  const capability =
    'createToolCallValidationRecovery({\n' +
    ' state: toolCallRecoveryState, observe: observeToolCallRecoveryResponse, resolve: resolveToolCallRecovery,\n' +
    ' isInitialModel: model => ' +
    initial +
    ' && model?.api === ' +
    effective +
    '.api && model?.provider === ' +
    effective +
    '.provider && model?.id === ' +
    effective +
    '.id && model?.baseUrl === ' +
    effective +
    '.baseUrl,\n' +
    ' isAborted: () => ' +
    session +
    '.abortSignal.aborted || ' +
    terminalDelivery +
    ',\n' +
    ' assertActive: () => { ' +
    session +
    '.throwIfAborted(); ' +
    active +
    '(); if (' +
    terminalDelivery +
    ') throw new Error("Tool-call correction cannot continue after terminal delivery"); },\n' +
    ' hasBudget: () => !' +
    native.isRunRetryBudgetExhausted +
    '(' +
    budgetName +
    '),\n' +
    ' consumeBudget: () => { ' +
    native.recordRunRetry +
    '(' +
    budgetName +
    ', "recovery"); ' +
    native.beginRunAttempt +
    '(' +
    budgetName +
    '); },\n' +
    ' onDecision: (decision, available) => ' +
    native.emitDiagnosticsTimelineEvent +
    '({ type: "mark", name: "model.recovery.decision", runId: ' +
    run +
    '.runId, attributes: {' +
    'decision: decision.action === "retry" && available ? "accepted" : "rejected", reason: TOOL_CALL_RECOVERY_REASON,' +
    'detail: decision.action === "retry" && !available ? "run_budget_exhausted" : decision.reason, ' +
    'retryAttempt: toolCallRecoveryState.attempts, maxRetries: TOOL_CALL_RECOVERY_LIMIT } }, {config: ' +
    run +
    '.config}),\n' +
    ' onRetry: async () => {\n' +
    'const toolCallRecoveryEvent = { stream: "lifecycle", data: { phase: "progress", stage: "retrying", ' +
    'reason: TOOL_CALL_RECOVERY_REASON, retryAttempt: toolCallRecoveryState.attempts, maxRetries: TOOL_CALL_RECOVERY_LIMIT, at: Date.now() } };\n' +
    native.emitAgentEvent +
    '({ runId: ' +
    run +
    '.runId, sessionKey: ' +
    run +
    '.sessionKey, ...toolCallRecoveryEvent });\n' +
    'await ' +
    run +
    '.onAgentEvent?.(toolCallRecoveryEvent);\n' +
    '} })';
  const changes = [];
  const replace = (node, text) => changes.push({ start: node.getStart(), end: node.end, text });
  const insert = (at, text) => changes.push({ start: at, end: at, text: '\n' + text });
  insert(statement(budget).end, 'const toolCallRecoveryState = { attempts: 0, claimed: false };');
  const comma = runOptions.properties.hasTrailingComma ? '' : ',';
  insert(
    runOptions.properties.end,
    comma + 'toolCallRecovery: ' + initial + ' ? ' + capability + ' : undefined,',
  );
  const normalized = call(fn, 'normalizeEmbeddedRunAttempt');
  insert(
    statement(normalized).end,
    'const toolCallRecoveryHandled = toolCallRecoveryState.claimed;',
  );
  const refresh = select(
    fn,
    node =>
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'continueAfterAttempt',
    'runtime refresh',
  );
  replace(refresh, '!toolCallRecoveryHandled && (' + refresh.getText() + ')');
  const terminalBase = one(
    nodes(fn, node => ts.isVariableDeclaration(node) && node.name.getText() === 'terminalBase'),
    'terminal attempt identity',
  ).initializer;
  const terminalObject = terminalBase.body.expression;
  insert(terminalObject.getStart() + 1, 'toolCallRecoveryHandled: toolCallRecoveryState.claimed,');
  const retryActions = [
    ['recoverEmbeddedRunAttempt', '({ action: "proceed" })'],
    [
      'handleEmbeddedAssistantFailure',
      '({ action: "proceed", thinkLevel: RECOVERY_THINKING' +
        ', authRetryPending: false, emptyErrorRetries: RECOVERY_EMPTY, overloadProfileRotations: RECOVERY_OVERLOAD,' +
        ' lastRetryFailoverReason: RECOVERY_LAST, assistantProfileFailureReason: null })',
    ],
  ];
  for (const [name, alternative] of retryActions) {
    const invocation = call(fn, name);
    if (!ts.isAwaitExpression(invocation.parent)) throw new Error(name + ': expected await');
    const previous = key =>
      one(properties(invocation.arguments[0], key), key).initializer.getText();
    const result =
      name === 'handleEmbeddedAssistantFailure'
        ? alternative
            .replace('RECOVERY_THINKING', '(' + previous('getThinkLevel') + ')()')
            .replace('RECOVERY_EMPTY', previous('emptyErrorRetries'))
            .replace('RECOVERY_OVERLOAD', previous('overloadProfileRotations'))
            .replace('RECOVERY_LAST', previous('previousRetryFailoverReason'))
        : alternative;
    replace(
      invocation.parent,
      'toolCallRecoveryHandled ? ' + result + ' : (' + invocation.parent.getText() + ')',
    );
  }
  const permissionRestart = one(
    nodes(
      fn,
      node =>
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'prepareRestart',
    ),
    'permission restart',
  );
  const permissionBranch = one(
    nodes(
      fn,
      node =>
        ts.isIfStatement(node) &&
        nodes(node.expression, item => item === permissionRestart).length === 1,
    ),
    'permission restart admission',
  );
  insert(
    permissionBranch.thenStatement.getStart() + 1,
    'if (toolCallRecoveryHandled) throw new Error("Tool-call correction cannot restart after a permission change");',
  );
  const normalizedBinding = normalized.parent.parent.name.getText();
  const outerNormalizeRetry = one(
    nodes(
      fn,
      node =>
        ts.isIfStatement(node) &&
        ts.isBinaryExpression(node.expression) &&
        node.expression.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        node.expression.left.getText() === normalizedBinding + '.action' &&
        ts.isStringLiteralLike(node.expression.right) && node.expression.right.text === 'retry',
    ),
    'normalized outer retry',
  );
  // Native normalization still owns persistence/accounting. An incompatible
  // outer restart ends through its existing error path after a claimed response.
  insert(
    outerNormalizeRetry.thenStatement.getStart() + 1,
    'if (toolCallRecoveryHandled) throw new Error("Tool-call format recovery cannot restart the native attempt");',
  );
  const resolveTerminal = call(fn, 'resolveEmbeddedRunTerminal');
  const terminalOptions = resolveTerminal.arguments[0];
  insert(
    terminalOptions.properties.end,
    (terminalOptions.properties.hasTrailingComma ? '' : ',') + 'toolCallRecoveryHandled,',
  );
  const resultDecl = one(
    nodes(
      fn,
      node =>
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        ts.isIdentifier(node.initializer) &&
        node.initializer.getText() === resolveTerminal.parent.parent.name.getText(),
    ),
    'selected terminal result',
  );
  const resultName = one(
    resultDecl.name.elements.filter(
      node => (node.propertyName ?? node.name).getText() === 'result',
    ),
    'terminal result',
  ).name.getText();
  insert(
    statement(resultDecl).end,
    'if (toolCallRecoveryHandled) ' +
      resultName +
      '.meta.modelFallbackStopReason ??= "tool_call_format_recovery";',
  );
  const dispatchCatch = one(
    nodes(
      fn,
      node =>
        ts.isCatchClause(node) && node.block.getText().includes('recoverThrownHarnessAuthFailure'),
    ),
    'dispatch catch',
  );
  insert(
    dispatchCatch.block.getStart() + 1,
    'if (toolCallRecoveryState.claimed) throw ' +
      dispatchCatch.variableDeclaration.name.getText() +
      ';',
  );
  const outer = one(
    nodes(
      fn,
      node =>
        ts.isTryStatement(node) &&
        node.finallyBlock &&
        nodes(node.finallyBlock, item => callNamed(item, 'settleEmbeddedRun')).length === 1,
    ),
    'native settlement owner',
  );
  if (outer.catchClause) throw new Error('Runner settlement already has catch');
  insert(outer.getStart(), 'try {');
  insert(
    outer.end,
    '} catch (toolCallRecoveryError) {\n' +
      'if (toolCallRecoveryState.claimed) {\n' +
      'const toolCallRecoveryFailure = toolCallRecoveryError instanceof Error ? toolCallRecoveryError : new Error(String(toolCallRecoveryError), { cause: toolCallRecoveryError });\n' +
      native.recordModelFallbackStop +
      '(toolCallRecoveryFailure);\nthrow toolCallRecoveryFailure;\n}\nthrow toolCallRecoveryError;\n}',
  );
  return edit(source, changes);
}

function transformFinalization(source) {
  const ast = parse(source);
  const fn = one(ast.statements.filter(ts.isFunctionDeclaration), 'finalization');
  const request = call(fn, 'resolveSettledTurnFinalizationRequest');
  const input = fn.parameters[0].name.getText();
  return edit(source, [
    {
      start: request.getStart(),
      end: request.end,
      text: `${input}.toolCallRecoveryHandled ? null : (${request.getText()})`,
    },
  ]);
}

function transformAttemptDispatch(source) {
  const ast = parse(source);
  const owner = one(
    nodes(
      ast,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isPropertyAccessExpression(node.initializer) &&
        node.initializer.name.text === 'runParams',
    ),
    'native run parameters',
  ).name.getText();
  const params = one(
    nodes(
      ast,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer) &&
        properties(node.initializer, 'operation').some(
          property => property.initializer?.text === 'attempt',
        ),
    ),
    'native attempt parameters',
  );
  const input = params.initializer.properties;
  return edit(source, [
    {
      start: input.end,
      end: input.end,
      text: `${input.hasTrailingComma ? '' : ','}toolCallRecovery: ${owner}.toolCallRecovery,`,
    },
  ]);
}

function transformPromptSubmission(source) {
  const ast = parse(source);
  const local = key =>
    one(
      nodes(
        ast,
        node => ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === key,
      ),
      'prompt ' + key,
    ).name.getText();
  const install = call(ast, 'installProviderPromptHistoryTransform');
  const cleanupBinding = install.parent.name.getText();
  const prompt = one(
    nodes(
      ast,
      node =>
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'promptActiveSession',
    ),
    'native prompt submission',
  );
  const promptOwner = one(
    nodes(
      ast,
      node =>
        ts.isTryStatement(node) &&
        node.finallyBlock &&
        nodes(node.tryBlock, child => child === prompt).length === 1 &&
        nodes(
          node.finallyBlock,
          child => ts.isCallExpression(child) && child.expression.getText() === cleanupBinding,
        ).length === 1,
    ),
    'prompt cleanup owner',
  );
  const cleanup = one(
    nodes(
      promptOwner.finallyBlock,
      node => ts.isCallExpression(node) && node.expression.getText() === cleanupBinding,
    ),
    'native prompt cleanup',
  );
  return edit(source, [
    {
      start: promptOwner.getStart(),
      end: promptOwner.getStart(),
      text:
        'const toolCallRecovery = ' +
        local('attempt') +
        '.toolCallRecovery;\nlet toolCallRecoveryCleanup;\n',
    },
    {
      start: promptOwner.tryBlock.statements.pos,
      end: promptOwner.tryBlock.statements.pos,
      text:
        '\ntoolCallRecoveryCleanup = installToolCallValidationRecovery(' +
        local('activeSession') +
        '.agent, toolCallRecovery);',
    },
    {
      start: statement(cleanup).getStart(),
      end: statement(cleanup).getStart(),
      text: 'toolCallRecoveryCleanup?.();\n',
    },
  ]);
}

function transformCoreStream(source) {
  const ast = parse(source);
  const fn = one(ast.statements.filter(ts.isFunctionDeclaration), 'core stream');
  const config = fn.parameters[1].name.getText();
  const finalize = one(
    nodes(
      ast,
      node => ts.isFunctionDeclaration(node) && node.name?.text === 'finalizeAssistantMessage',
    ),
    'core stream finalization',
  );
  const terminal = one(finalize.parameters, 'core terminal').name.getText();
  const changes = [];
  const result = one(
    nodes(
      finalize,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isAwaitExpression(node.initializer) &&
        ts.isCallExpression(node.initializer.expression) &&
        ts.isPropertyAccessExpression(node.initializer.expression.expression) &&
        node.initializer.expression.expression.name.text === 'result',
    ),
    'core result',
  );
  const resultName = result.name.getText();
  const returned = one(
    nodes(
      finalize,
      node =>
        ts.isReturnStatement(node) &&
        node.expression &&
        ts.isObjectLiteralExpression(node.expression),
    ),
    'core stream return',
  ).expression;
  const value = key => {
    const property = one(properties(returned, key), 'core return ' + key);
    const expression = ts.isShorthandPropertyAssignment(property)
      ? property.name
      : property.initializer;
    if (!ts.isIdentifier(expression)) throw new Error('Core stream binding changed: ' + key);
    return expression.text;
  };
  const executed = value('executedIds'),
    batches = value('batches');
  const fragmentCall = call(finalize, 'remainingFragment');
  const fragment = one(
    nodes(
      fn,
      node =>
        ts.isVariableDeclaration(node) && node.name.getText() === fragmentCall.expression.getText(),
    ),
    'core fragment',
  );
  const count = one(
    nodes(
      fragment.initializer,
      node =>
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        ts.isIdentifier(node.left) &&
        node.right.getText() === '0',
    ),
    'core committed count',
  ).left.getText();
  const aborts = nodes(finalize, node => callNamed(node, 'abortFailedResponse'));
  const firstAbort = aborts[0]?.arguments[0];
  const effective = aborts[1]?.arguments[0].getText();
  const repetition = one(
    nodes(
      finalize,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isConditionalExpression(node.initializer) &&
        node.name.getText() === effective,
    ),
    'repetition-proof response',
  ).initializer.condition.getText();
  const tail = call(finalize, 'remainingFragment').arguments[0];
  if (
    aborts.length !== 2 ||
    !firstAbort ||
    !ts.isBinaryExpression(firstAbort) ||
    firstAbort.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken ||
    firstAbort.right.getText() !== terminal ||
    aborts[0].end >= result.getStart() ||
    aborts[1].getStart() <= result.end ||
    tail.getText() !== effective ||
    aborts[1].end >= tail.getStart()
  )
    throw new Error('Core response abort and repetition fences changed');
  const runSignal = fn.parameters[2].name.getText();
  const providerOptions = one(
    nodes(
      fn,
      node =>
        ts.isObjectLiteralExpression(node) && properties(node, 'asyncToolExecution').length === 1,
    ),
    'native provider options',
  );
  const spread = one(
    providerOptions.properties.filter(node => {
      if (!ts.isSpreadAssignment(node)) return false;
      const expression = ts.isParenthesizedExpression(node.expression)
        ? node.expression.expression
        : node.expression;
      return expression.getText() === config;
    }),
    'native provider config spread',
  );
  const providerCall = statement(providerOptions);
  changes.push({
    start: providerCall.getStart(),
    end: providerCall.getStart(),
    text:
      'const toolCallRecoveryConfig = ' +
      config +
      ';\n' +
      'const toolCallRecoveryProviderOptions = toolCallRecoveryConfig.toolCallRecovery ? { ...toolCallRecoveryConfig } : undefined;\n' +
      'if (toolCallRecoveryProviderOptions) delete toolCallRecoveryProviderOptions.toolCallRecovery;\n',
  });
  changes.push({
    start: spread.expression.getStart(),
    end: spread.expression.end,
    text: '(toolCallRecoveryProviderOptions ?? ' + config + ')',
  });
  // Both native aborts close only the current response. Reuse the outer run
  // signal for continuation after the actual completed stream result.
  const handoff =
    '\nconst toolCallRecoveryHandoff = !' +
    repetition +
    ' && ' +
    terminal +
    ' === ' +
    resultName +
    ' && ' +
    executed +
    '.size === 0 && ' +
    count +
    ' === 0 && ' +
    batches +
    '.length === 0 && !' +
    runSignal +
    '?.aborted' +
    ' ? await prepareToolCallValidationHandoff(toolCallRecoveryConfig, ' +
    resultName +
    ', {executedCount: ' +
    executed +
    '.size, committedCount: ' +
    count +
    ', batchCount: ' +
    batches +
    '.length, aborted: false, signal: ' +
    runSignal +
    '}) : undefined;';
  changes.push({ start: statement(aborts[1]).end, end: statement(aborts[1]).end, text: handoff });
  changes.push({
    start: tail.getStart(),
    end: tail.end,
    text: 'toolCallRecoveryHandoff?.message ?? ' + effective,
  });
  changes.push({
    start: returned.getStart() + 1,
    end: returned.getStart() + 1,
    text:
      'toolCallRecoveryFeedback: toolCallRecoveryHandoff?.feedback, toolCallRecoveryModel: toolCallRecoveryHandoff?.model,' +
      'toolCallRecoveryModelOwner: toolCallRecoveryHandoff ? toolCallRecoveryConfig.model : undefined,',
  });
  return edit(source, changes);
}

function transformCoreLoop(source) {
  const ast = parse(source);
  const fn = one(ast.statements.filter(ts.isFunctionDeclaration), 'core loop');
  const initial = fn.parameters[2].name.getText();
  const config = one(
    nodes(ast, node => ts.isVariableDeclaration(node) && node.initializer?.getText() === initial),
    'core active config',
  ).name.getText();
  const pending = one(
    nodes(fn, node =>
      ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) && ts.isBinaryExpression(node.right) &&
      node.right.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      ts.isPropertyAccessExpression(node.right.left) && node.right.left.name.text === 'steeringMessages' &&
      ts.isArrayLiteralExpression(node.right.right) && node.right.right.elements.length === 0,
    ),
    'core pending steering messages',
  ).left.text;
  one(
    fn.body.statements.flatMap(item =>
      ts.isVariableStatement(item)
        ? item.declarationList.declarations.filter(node =>
            node.name.getText() === pending &&
            node.initializer && ts.isArrayLiteralExpression(node.initializer) &&
            node.initializer.elements.length === 0,
          )
        : [],
    ),
    'core pending message queue',
  );
  const streamed = one(
    nodes(
      ast,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isAwaitExpression(node.initializer) &&
        callNamed(node.initializer.expression, 'streamAgentResponse'),
    ),
    'core streamed response',
  ).name.getText();
  const snapshot = one(
    nodes(
      ast,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isAwaitExpression(node.initializer) &&
        ts.isCallExpression(node.initializer.expression) &&
        ts.isPropertyAccessExpression(node.initializer.expression.expression) &&
        node.initializer.expression.expression.name.text === 'prepareNextTurn',
    ),
    'core next turn',
  ).name.getText();
  const stops = nodes(
    ast,
    node =>
      ts.isIfStatement(node) &&
      (node.expression.getText() === `${snapshot}?.stop` ||
        nodes(
          node.expression,
          item => ts.isPropertyAccessExpression(item) && item.name.text === 'shouldStopAfterTurn',
        ).length > 0),
  );
  if (stops.length !== 2) throw new Error('Core continuation stop policy changed');
  const last = stops.find(node => node.expression.getText() === `${snapshot}?.stop`);
  const changes = stops.map(node => {
    const terminal = one(
      nodes(
        node.thenStatement,
        item => ts.isExpressionStatement(item) && nodes(item, part =>
          ts.isPropertyAssignment(part) && part.name.getText() === 'type' &&
          ts.isStringLiteralLike(part.initializer) && part.initializer.text === 'agent_end',
        ).length === 1,
      ),
      'core policy stop',
    );
    return {
      start: terminal.getStart(),
      end: terminal.getStart(),
      text: `if (${streamed}.toolCallRecoveryFeedback) throw new Error("Tool-call correction was stopped by native turn policy");\n`,
    };
  });
  changes.push({
    start: last.end,
    end: last.end,
    text:
      '\nif (' +
      streamed +
      '.toolCallRecoveryFeedback) {\n' +
      'if (' +
      streamed +
      '.toolCallRecoveryModelOwner !== ' +
      config +
      '.model) throw new Error("Tool-call correction model owner changed before continuation");\n' +
      'assertToolCallValidationModel(' +
      streamed +
      '.toolCallRecoveryModel, ' +
      config +
      '.model); ' +
      pending +
      '.push(' +
      streamed +
      '.toolCallRecoveryFeedback); }',
  });
  return edit(source, changes);
}

function transformCore(source, file = '<core>', { verifyOnly = false } = {}) {
  if (!extractFunction(source, 'streamAgentResponse')) return source;
  const changes = [];
  const apply = (current, transform) => {
    const applied = current.includes('toolCallRecovery');
    const native = applied ? restoreNative(current) : current;
    const expected = transform(native);
    if (applied && canonicalHelper(current) !== canonicalHelper(expected))
      throw new Error(`${file}: historical or partial core validation handoff`);
    if (verifyOnly && !applied) throw new Error(`${file}: missing core validation handoff`);
    return applied ? current : expected;
  };
  for (const [name, transform] of [
    ['streamAgentResponse', transformCoreStream],
    ['runLoop', transformCoreLoop],
  ]) {
    const part = extractFunction(source, name);
    if (!part) throw new Error(`${file}: missing ${name}`);
    const expected = apply('async ' + part.body, transform);
    changes.push({ start: part.start, end: part.end, text: expected.replace(/^async\s+/, '') });
  }
  const method = one(
    nodes(
      parse(source),
      node => ts.isMethodDeclaration(node) && node.name.getText() === 'createLoopConfig',
    ),
    'native Agent config',
  );
  const parameters = method.parameters.map(parameter => parameter.getText()).join(', ');
  const current = 'function createLoopConfig(' + parameters + ') ' + method.body.getText();
  const expected = apply(current, native => {
    const fn = one(parse(native).statements.filter(ts.isFunctionDeclaration), 'native config');
    const returned = one(fn.body.statements.filter(ts.isReturnStatement), 'native config return')
      .expression;
    if (!returned || !ts.isIdentifier(returned)) throw new Error('Native config owner changed');
    const object = one(
      nodes(
        fn,
        node =>
          ts.isVariableDeclaration(node) && node.name.getText() === returned.text &&
          node.initializer && ts.isObjectLiteralExpression(node.initializer) &&
          ['model', 'getSteeringMessages', 'getFollowUpMessages']
            .every(key => properties(node.initializer, key).length === 1),
      ),
      'native loop config object',
    ).initializer;
    return edit(native, [
      {
        start: object.getStart() + 1,
        end: object.getStart() + 1,
        text: 'toolCallRecovery: readToolCallValidationRecovery(this),',
      },
    ]);
  });
  const nextBody = one(
    parse(expected).statements.filter(ts.isFunctionDeclaration),
    'native config',
  ).body.getText();
  changes.push({ start: method.body.getStart(), end: method.body.end, text: nextBody });
  return verifyOnly ? source : edit(source, changes);
}

function transformTerminal(source) {
  const ast = parse(source);
  const fn = one(ast.statements.filter(ts.isFunctionDeclaration), 'terminal');
  const input = one(fn.parameters, 'terminal input').name.getText();
  const retry = call(fn, 'resolveNonVisibleTurnRetryInstructions');
  const selection = retry.parent;
  if (!ts.isConditionalExpression(selection)) throw new Error('Native retry choice changed');
  // The settled-tool continuation chooses an instruction inside this same gate.
  const admission =
    ts.isConditionalExpression(selection.parent) &&
    selection.parent.whenTrue === selection &&
    selection.whenFalse === retry &&
    selection.condition.getText() === input + '.settledToolContinuation'
      ? selection.parent
      : selection;
  const retryBinding = admission.condition.getText();
  const retryGate = one(
    nodes(fn, node => ts.isVariableDeclaration(node) && node.name.getText() === retryBinding),
    'native reply retry admission',
  ).initializer;
  const finalization = one(
    nodes(
      fn,
      node =>
        ts.isIfStatement(node) &&
        nodes(node.thenStatement, item =>
          ts.isBinaryExpression(item) &&
          item.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
          ts.isPropertyAccessExpression(item.left) &&
          item.left.name.text === 'beforeFinalizeRevisionAttempts' &&
          ts.isNumericLiteral(item.right) && item.right.text === '1',
        ).length === 1,
    ),
    'native finalize rejection',
  );
  const complete = nodes(fn, node => callNamed(node, 'completeEmbeddedRun')).at(-1);
  if (
    !complete ||
    !ts.isObjectLiteralExpression(complete.arguments[0]) ||
    !ts.isBinaryExpression(retryGate) ||
    retryGate.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken
  )
    throw new Error('Terminal completion owner changed');
  const previous = complete.arguments[0].getText();
  // A rejected draft is hidden even though this capability precludes the native
  // outer regeneration. Every other admitted completion keeps the native path.
  const revision =
    'if (' +
    input +
    '.toolCallRecoveryHandled && (' +
    finalization.expression.getText() +
    ')) {\n' +
    'return ' +
    complete.expression.getText() +
    '({ ...(' +
    previous +
    '), payloadCount: 0, payloadsForTerminalPath: undefined,\n' +
    'prepared: { ...' +
    input +
    '.prepared, finalAssistantVisibleText: undefined, finalAssistantRawText: undefined },\n' +
    'emptyAssistantReplyIsSilent: false, intentionalTerminalCompletion: false, incompleteTurnFallbackSafe: false,\n' +
    'incompleteTurnText: "Agent response was rejected by the finalization hook after tool-call format recovery." });\n}';
  return edit(source, [
    {
      start: retryGate.getStart(),
      end: retryGate.end,
      text: '!' + input + '.toolCallRecoveryHandled && (' + retryGate.getText() + ')',
    },
    { start: finalization.getStart(), end: finalization.getStart(), text: revision + '\n' },
  ]);
}

// Remove only this capability's additions, regenerate from native owners and
// compare the entire function. Markers never establish a complete patch.
function restoreNative(source) {
  const own = node =>
    nodes(node, item => ts.isIdentifier(item) && /^toolCallRecovery/.test(item.text)).length > 0;
  const result = ts.transform(parse(source), [
    context => {
      const visit = node => {
        if (ts.isVariableStatement(node)) {
          const declarations = node.declarationList.declarations.filter(
            item => !/^toolCallRecovery/.test(item.name.getText()),
          );
          if (!declarations.length) return undefined;
          node = ts.factory.updateVariableStatement(
            node,
            node.modifiers,
            ts.factory.updateVariableDeclarationList(node.declarationList, declarations),
          );
        }
        if (ts.isIfStatement(node) && own(node.expression)) return undefined;
        if (
          ts.isExpressionStatement(node) &&
          own(node.expression) &&
          !callNamed(node.expression, 'abortFailedResponse')
        )
          return undefined;
        if (ts.isConditionalExpression(node) && own(node.condition)) {
          const branch = node.whenFalse;
          return ts.visitNode(
            ts.isParenthesizedExpression(branch) ? branch.expression : branch,
            visit,
          );
        }
        if (
          ts.isBinaryExpression(node) &&
          [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.QuestionQuestionToken].includes(
            node.operatorToken.kind,
          ) &&
          own(node.left)
        ) {
          const branch = node.right;
          return ts.visitNode(
            ts.isParenthesizedExpression(branch) ? branch.expression : branch,
            visit,
          );
        }
        if (ts.isObjectLiteralExpression(node))
          node = ts.factory.updateObjectLiteralExpression(
            node,
            node.properties.filter(item => !/^toolCallRecovery/.test(item.name?.getText() ?? '')),
          );
        if (
          ts.isTryStatement(node) &&
          node.catchClause?.variableDeclaration?.name.getText() === 'toolCallRecoveryError'
        ) {
          const inner = node.tryBlock.statements;
          if (
            node.finallyBlock ||
            inner.length !== 1 ||
            !ts.isTryStatement(inner[0]) ||
            !inner[0].finallyBlock
          )
            throw new Error(
              'Historical or partial recovery settlement boundary; rebuild pristine runtime',
            );
          return ts.visitNode(inner[0], visit);
        }
        return ts.visitEachChild(node, visit, context);
      };
      return root => ts.visitNode(root, visit);
    },
  ]);
  try {
    return ts.createPrinter({ removeComments: false }).printFile(result.transformed[0]);
  } finally {
    result.dispose();
  }
}

function nativeReferences(source, loopSource) {
  const loop = parse(loopSource);
  const names = (root, name) => [
    ...new Set(nodes(root, node => callNamed(node, name)).map(node => node.expression.getText())),
  ];
  const owner = name =>
    extractFunction(source, one(names(loop, name), `${name} owner`))?.ast ?? loop;
  const recovery = owner('recoverEmbeddedRunAttempt');
  const review = owner('createProviderReviewRun');
  return Object.fromEntries(
    NATIVE_REFERENCES.map(name => {
      const origin =
        name === 'recordModelFallbackStop'
          ? review
          : ['recordRunRetry', 'isRunRetryBudgetExhausted', 'beginRunAttempt'].includes(name)
            ? loop
            : recovery;
      const candidates = names(origin, name);
      if (candidates.length > 1) throw new Error(`${name}: ambiguous native recovery binding`);
      return [name, candidates[0] ?? name];
    }),
  );
}

function transformRunner(source, file = '<runtime>', { verifyOnly = false } = {}) {
  const changes = [];
  const transforms = {
    runPreparedEmbeddedLoop: transformLoop,
    prepareSettledTurnFinalization: transformFinalization,
    resolveEmbeddedRunTerminal: transformTerminal,
    prepareAndDispatchEmbeddedRunAttempt: transformAttemptDispatch,
    submitEmbeddedAttemptPrompt: transformPromptSubmission,
  };
  for (const [name, transform] of Object.entries(transforms)) {
    const part = extractFunction(source, name);
    if (!part) continue;
    if (!/\basync\s+$/.test(source.slice(0, part.start)))
      throw new Error(`${name}: async owner changed`);
    const current = 'async ' + part.body;
    const applied = current.includes('toolCallRecovery');
    const native = applied ? restoreNative(current) : current;
    const references =
      name === 'runPreparedEmbeddedLoop' ? nativeReferences(source, current) : undefined;
    const expected = transform(native, references);
    if (applied && canonicalHelper(current) !== canonicalHelper(expected))
      throw new Error(`${file}: historical or partial ${name} format recovery`);
    if (verifyOnly && !applied) throw new Error(`${file}: missing ${name} format recovery`);
    if (!applied)
      changes.push({ start: part.start, end: part.end, text: expected.replace(/^async\s+/, '') });
  }
  return edit(source, changes);
}

function transformDispatch(source, file = '<runtime>', { verifyOnly = false } = {}) {
  const part = extractFunction(source, 'dispatchAgentRunFromGateway');
  if (!part) return source;
  const { fn, ast, body } = part;
  const params = one(fn.parameters, 'dispatch parameters').name.getText(ast);
  const diagnostic = one(
    nodes(
      fn,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        callNamed(node.initializer, 'createAgentRunDiagnostics'),
    ),
    'dispatch privacy',
  );
  const reader = one(
    nodes(
      fn,
      node =>
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isBinaryExpression(node.initializer) &&
        node.initializer.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
        callNamed(node.initializer.left, 'readAgentRunTerminalError'),
    ),
    'terminal diagnostic reader',
  ).initializer.left;
  const result = one(reader.arguments, 'terminal result').getText(ast);
  const summary = one(
    nodes(
      fn,
      node =>
        ts.isPropertyAssignment(node) &&
        node.name.getText(ast) === 'summary' &&
        ts.isConditionalExpression(node.initializer) &&
        ts.isConditionalExpression(node.initializer.whenFalse),
    ),
    'dispatch failure summary',
  ).initializer;
  const continuation = one(
    nodes(
      fn,
      node =>
        ts.isArrowFunction(node) &&
        node.parameters.length === 1 &&
        node.parameters[0].name.getText(ast) === result &&
        nodes(node.body, item => item === reader).length === 1,
    ),
    'dispatch result owner',
  );
  const responseResult = one(
    properties(summary.parent.parent, 'result'),
    'dispatch response result',
  );
  if (
    !nodes(continuation.body, node => node === summary).length ||
    (ts.isShorthandPropertyAssignment(responseResult)
      ? responseResult.name
      : responseResult.initializer
    )?.getText(ast) !== result
  )
    throw new Error('Dispatch diagnostic lost its exact result');
  const status = summary.condition.left?.getText(ast);
  const original = `${status} === "timeout" ? "aborted" : ${status} === "error" ? "failed" : "completed"`;
  const project = nodes(summary, node => callNamed(node, 'projectToolCallRecoveryFailureSummary'));
  const applied = project.length > 0;
  const summaryProjection = applied
    ? one(project, 'native result summary projection').expression.getText(ast)
    : 'projectToolCallRecoveryFailureSummary';
  const expected = original.replace(
    '"failed"',
    `${summaryProjection}(${result}, ${reader.expression.getText(ast)}(${result}), ${params}.abortController.signal.aborted || toolCallRecoveryIncognito)`,
  );
  const suppression = diagnostic.name.getText(ast) + '.incognito';
  const locals = nodes(
    fn,
    node =>
      ts.isVariableDeclaration(node) && node.name.getText(ast) === 'toolCallRecoveryIncognito',
  );
  if (
    applied
      ? locals.length !== 1 || locals[0].initializer?.getText(ast) !== suppression
      : locals.length !== 0
  )
    throw new Error('Partial recovery diagnostic privacy.');
  equivalent(
    summary.getText(ast),
    applied ? expected : original,
    [params, result, status],
    'dispatch failure projection',
  );
  if (verifyOnly && !applied) throw new Error(`${file}: missing dispatch failure projection`);
  const next = edit(body, [
    { start: summary.getStart(ast), end: summary.end, text: expected },
    {
      start: statement(diagnostic).end,
      end: statement(diagnostic).end,
      text: '\nconst toolCallRecoveryIncognito = ' + suppression + ';',
    },
  ]);
  return applied ? source : edit(source, [{ start: part.start, end: part.end, text: next }]);
}

const SUPPORT = [
  {
    source: 'policy.mjs',
    target: 'tool-call-recovery-policy.mjs',
    names: [
      'resolveToolCallRecovery',
      'TOOL_CALL_RECOVERY_LIMIT',
      'TOOL_CALL_RECOVERY_REASON',
      'projectToolCallRecoveryFailureSummary',
    ],
  },
  {
    source: 'loop.mjs',
    target: 'tool-call-recovery-loop.mjs',
    names: [
      'createToolCallValidationRecovery',
      'installToolCallValidationRecovery',
      'readToolCallValidationRecovery',
      'prepareToolCallValidationHandoff',
      'assertToolCallValidationModel',
    ],
  },
  {
    source: 'facts.mjs',
    target: 'tool-call-recovery-facts.mjs',
    names: ['observeToolCallRecoveryResponse', 'projectToolCallRecoveryRejectionFeedback'],
  },
];
const supportSource = (root, entry) =>
  path.join(root, 'plugins/extensions/runtime-services/tool-call-recovery', entry.source);
function transformResultTypes(source, verifyOnly = false) {
  const before =
    'modelFallbackStopReason?: "agent_run_terminal_timeout" | "idle_timeout_circuit_breaker" | "provider_review_continuation";';
  const after = before.replace(';', ' | "tool_call_format_recovery";');
  if (source.split('modelFallbackStopReason?:').length !== 2)
    throw new Error('Recovery result type owner changed');
  if (source.split(after).length === 2 && source.split('"tool_call_format_recovery"').length === 2)
    return source;
  if (
    verifyOnly ||
    source.split(before).length !== 2 ||
    source.includes('tool_call_format_recovery')
  )
    throw new Error('Historical or partial recovery result type; rebuild pristine runtime');
  return source.replace(before, after);
}
function verifyBundledSupport(source, repoRoot) {
  for (const entry of SUPPORT) {
    verifyNativeSupportBindings(
      source,
      fs.readFileSync(supportSource(repoRoot, entry), 'utf8'),
      findMatchingDelimiter,
      { module: entry.target, owner: 'embedded-agent-B47UGHMf.mjs' },
    );
    if (
      entry.source === 'facts.mjs' &&
      extractFunction(source, 'finalizeOpenAICompletionsToolCalls')
    )
      verifyNativeSupportBindings(
        source,
        fs.readFileSync(supportSource(repoRoot, entry), 'utf8'),
        findMatchingDelimiter,
        { module: entry.target, owner: 'openai-completions-transport-DTnyHx7f.mjs' },
      );
    if (
      ['facts.mjs', 'loop.mjs'].includes(entry.source) &&
      extractFunction(source, 'streamAgentResponse')
    )
      verifyNativeSupportBindings(
        source,
        fs.readFileSync(supportSource(repoRoot, entry), 'utf8'),
        findMatchingDelimiter,
        { module: entry.target, owner: 'agent-core-aFORhQ5F.mjs' },
      );
    if (entry.source === 'loop.mjs' && extractFunction(source, 'submitEmbeddedAttemptPrompt'))
      verifyNativeSupportBindings(
        source,
        fs.readFileSync(supportSource(repoRoot, entry), 'utf8'),
        findMatchingDelimiter,
        { module: entry.target, owner: 'attempt-transcript-helpers-BiWXK6jz.mjs' },
      );
    if (entry.source === 'policy.mjs' && extractFunction(source, 'dispatchAgentRunFromGateway'))
      verifyNativeSupportBindings(
        source,
        fs.readFileSync(supportSource(repoRoot, entry), 'utf8'),
        findMatchingDelimiter,
        { module: entry.target, owner: 'agent-turn-service-CDGbw1rS.mjs' },
      );
  }
}
function bindSupport(source, file, verifyOnly, entries = SUPPORT) {
  if (isGatewayBundlePath(file)) return source;
  for (const entry of entries) {
    const sdk = file
      .replaceAll('\\', '/')
      .endsWith('/node_modules/@openclaw/ai/dist/openai-completions-transport-DTnyHx7f.mjs');
    const module = JSON.stringify(
      sdk
        ? `../../../../dist/native-support/${entry.target}`
        : nativeSupportImport(file, entry.target),
    );
    const declaration = `import { ${entry.names.join(', ')} } from ${module};`;
    const imports = parse(source).statements.filter(
      node => ts.isImportDeclaration(node) && node.moduleSpecifier.text === JSON.parse(module),
    );
    const clause = imports[0]?.importClause;
    if (
      imports.length === 1 &&
      clause &&
      !clause.name &&
      !clause.isTypeOnly &&
      ts.isNamedImports(clause.namedBindings) &&
      clause.namedBindings.elements.every(node => !node.propertyName && !node.isTypeOnly) &&
      clause.namedBindings.elements.map(node => node.name.text).join(',') === entry.names.join(',')
    )
      continue;
    if (verifyOnly || source.includes(`native-support/${entry.target}`))
      throw new Error(`${file}: missing or partial recovery support import`);
    source = declaration + '\n' + source;
  }
  return source;
}
function verifySupport(root, repoRoot, current) {
  for (const entry of SUPPORT) {
    const target = path.join(root, 'dist/native-support', entry.target);
    const exists = fs.existsSync(target);
    if (
      current
        ? !exists ||
          fs.readFileSync(target, 'utf8') !==
            fs.readFileSync(supportSource(repoRoot, entry), 'utf8')
        : exists
    )
      throw new Error('Historical or partial tool-call recovery support; rebuild pristine runtime');
  }
}
function processTargets(root, options, verifyOnly) {
  const repoRoot = options.repoRoot ?? path.resolve(__dirname, '../../..');
  const dependency = resolveNativeProviderTransportArtifact(root, { required: true });
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle);
  // The released workers import these owners and the installed AI producer.
  const ownerFiles = name => {
    const files = findFilesContaining(root, `function ${name}(`);
    if (files.length !== 1 + Number(bundled))
      throw new Error(`Recovery owner topology changed: ${name}`);
    return files;
  };
  const runnerFiles = ownerFiles('runPreparedEmbeddedLoop');
  const candidateFiles = ownerFiles('runAgentFallbackCandidates');
  const attemptFiles = ownerFiles('submitEmbeddedAttemptPrompt');
  const coreFiles = ownerFiles('streamAgentResponse');
  const dispatchFiles = ownerFiles('dispatchAgentRunFromGateway');
  if (
    JSON.stringify(ownerFiles('prepareAndDispatchEmbeddedRunAttempt')) !==
    JSON.stringify(runnerFiles)
  )
    throw new Error('Recovery attempt dispatch owner changed');
  if (JSON.stringify(ownerFiles('runLoop')) !== JSON.stringify(coreFiles))
    throw new Error('Recovery core loop owner changed');
  const types = ['channel-core-M5LAlanp'].map(name => {
    const file = path.join(root, 'dist', `${name}.d.ts`);
    return { file, original: readRuntimeTextFile(file) };
  });
  for (const name of ['prepareTerminalWithSettledTurnFinalization', 'resolveEmbeddedRunTerminal'])
    if (JSON.stringify(ownerFiles(name)) !== JSON.stringify(runnerFiles))
      throw new Error(`Recovery terminal owner changed: ${name}`);
  for (const file of [dependency.file, ...(bundled ? [bundle] : [])]) {
    const source = readRuntimeTextFile(file);
    for (const name of ['finalizeOpenAICompletionsToolCalls', 'processCompletionsStream'])
      if (!extractFunction(source, name))
        throw new Error(`Recovery producer owner changed: ${name}`);
  }
  const files = [
    ...new Set([
      dependency.file,
      ...runnerFiles,
      ...candidateFiles,
      ...attemptFiles,
      ...coreFiles,
      ...dispatchFiles,
    ]),
  ];
  const states = [
    ...files
      .filter(file => !isGatewayBundlePath(file))
      .map(file => readRuntimeTextFile(file).includes(CONTRACT)),
    ...types.map(entry => entry.original.includes('"tool_call_format_recovery"')),
  ];
  const current = states.every(Boolean);
  if (states.some(Boolean) && !current)
    throw new Error('Historical or partial recovery target set; rebuild pristine runtime');
  if ((bundled || verifyOnly) && !current)
    throw new Error('Recovery is not completely applied to source targets');
  verifySupport(root, repoRoot, current);
  const changes = files.map(file => {
    const original = readRuntimeTextFile(file);
    assertCurrentPatchContract(original, CONTRACT, file, false);
    const verify = verifyOnly || current || isGatewayBundlePath(file);
    let next = transformProducer(original, file, { verifyOnly: verify });
    next = transformCandidate(next, file, { verifyOnly: verify });
    next = transformRunner(next, file, { verifyOnly: verify });
    next = transformDispatch(next, file, { verifyOnly: verify });
    next = transformCore(next, file, { verifyOnly: verify });
    if (runnerFiles.includes(file)) {
      next = bindSupport(next, file, verify);
      if (isGatewayBundlePath(file)) verifyBundledSupport(next, repoRoot);
    } else if (attemptFiles.includes(file) || coreFiles.includes(file)) {
      next = bindSupport(
        next,
        file,
        verify,
        SUPPORT.filter(
          entry =>
            entry.source === 'loop.mjs' ||
            (coreFiles.includes(file) && entry.source === 'facts.mjs'),
        ),
      );
      if (isGatewayBundlePath(file)) verifyBundledSupport(next, repoRoot);
    } else if (file === dependency.file) {
      next = bindSupport(
        next,
        file,
        verify,
        SUPPORT.filter(entry => entry.source === 'facts.mjs'),
      );
    } else if (dispatchFiles.includes(file)) {
      next = bindSupport(
        next,
        file,
        verify,
        SUPPORT.filter(entry => entry.source === 'policy.mjs'),
      );
      if (isGatewayBundlePath(file)) verifyBundledSupport(next, repoRoot);
    }
    if (!verify) next = `// ${CONTRACT}\n` + next;
    return { file, original, next };
  });
  changes.push(
    ...types.map(entry => ({
      ...entry,
      next: transformResultTypes(entry.original, verifyOnly || current),
    })),
  );
  // Pure-read validation of every native/support target precedes all writes;
  // the existing patch transaction snapshots the independently loaded SDK too.
  for (const entry of SUPPORT)
    nativeSupportModule(root, entry.target, supportSource(repoRoot, entry), verifyOnly || current);
  return changes.flatMap(({ file, original, next }) =>
    !verifyOnly && writeIfChanged(file, original, next) ? [path.relative(root, file)] : [],
  );
}
module.exports = {
  applyPatch: (root, options = {}) => processTargets(root, options, false),
  verifyPatch: (root, options = {}) => processTargets(root, options, true),
  __testing: {
    transformProducer,
    transformCandidate,
    extractFunction,
    transformRunner,
    transformDispatch,
    transformCore,
    verifyBundledSupport,
    bindSupport,
    verifySupport,
    transformResultTypes,
    CONTRACT,
  },
};
