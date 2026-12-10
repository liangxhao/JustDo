'use strict';

// Capability: bounded continuation after an atomic, completed pre-dispatch rejection.
// Target: locked openclaw@2026.12.6 Completions producer, native loop and run owners.
// Scope: initial native model candidate, current transcript, configured correction limit.
// Safety: whole-batch zero dispatch, same native loop, existing writer and abort fences.
// Remove when: upstream provides the same producer proof and exclusive continuation.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const ts = require('typescript');
const {
  assertCurrentPatchContract,
  readRuntimeTextFile,
  writeIfChanged,
  nativeSupportModule,
  replaceUnique,
  findMatchingDelimiter,
} = require('./_patch-utils.js');
const {
  parseNativeSource: parse,
  oneNativeNode: one,
  extractNativeFunction,
  editNativeSource: edit,
  verifyNativeSupportBindings,
} = require('../../openclaw/native-support-contract.cjs');
const {
  resolveNativeProviderTransportArtifact,
} = require('../../openclaw/verify-openclaw-pristine-contracts.cjs');

const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');
const { functionRange } = require('./prepared-read-patch-shapes.js');

const extractFunction = (source, name) =>
  extractNativeFunction(source, name, findMatchingDelimiter, true);
// Hash the entire native owner, including its unchanged admission and dispatch
// logic. Reverse the edits during verification to reject mixed and stale shapes.
const producerOwners = {
  finalizeOpenAICompletionsToolCalls: {
    hashes: ['c2912d0c1020447f9fdc26474945fdc1dcb24f87df69115ac862709b5a1f3d4f'],
    edits: [
      ['const rejectToolCalls = () => {', `const rejectToolCalls = (toolCallRecoveryInvalid) => {
if (toolCallRecoveryInvalid && options.terminalStreamComplete === true) {
    const firstCall = toolCalls[0];
    if (options.plainUnphasedText && options.nativeToolBlocks?.has(firstCall) && output.endTurn !== true &&
      (output.phase === undefined || output.phase === "commentary")) {
      for (const block of output.content) {
        if (block === firstCall) break;
        if (block.type === "text" && block.textSignature === undefined && block.phase === undefined)
          block.textSignature = JSON.stringify({ v: 1, id: options.makeCommentaryId(), phase: "commentary" });
      }
    }
    output.errorCode = "malformed_tool_call_arguments";
    output.diagnostics = [...(output.diagnostics ?? []), {
      type: "tool_call_pre_dispatch_rejection", timestamp: Date.now(), details: {
        batchRejected: true, streamComplete: true, dispatchCount: 0,
        feedback: projectToolCallRecoveryRejectionFeedback(toolCalls.map(call => ({ name: call.name, partialArgs: call.partialJson })), finalizeTerminalToolCallArguments)
      }
    }];
  }`],
      ['} catch {\n\t\trejectToolCalls();', '} catch (toolCallRecoveryError) {\n\t\trejectToolCalls(toolCallRecoveryError?.errorCode === "malformed_tool_call_arguments");'],
      ['rejectToolCalls();', 'rejectToolCalls(true);'],
    ],
  },
  processCompletionsStream: {
    // 028 changes this same owner. Accept only the exact raw and 028 shapes.
    hashes: ['7155f9a8df176480268b9dd63e84cd8353c689239617ac079b2b232c321a4246',
      '93dd70414f74e2015488dbabecee3a72975f22369dd13f1d35cda0bd007b219d'],
    edits: [
      ['const toolCallBlocksByIndex = /* @__PURE__ */ new Map();',
        'const toolCallRecoveryStreamState = { refused: false, plainUnphasedText: true };\nconst toolCallBlocksByIndex = /* @__PURE__ */ new Map();'],
      ['readOpenAICompletionsContentDeltas(choiceDelta.content, choiceDelta.refusal, reasoningBatch.mirroredThinking);',
        `readOpenAICompletionsContentDeltas(choiceDelta.content, choiceDelta.refusal, reasoningBatch.mirroredThinking);
toolCallRecoveryStreamState.refused ||= contentDeltas.some(delta => delta.kind === "text" && delta.source === "refusal");
toolCallRecoveryStreamState.plainUnphasedText &&= choiceDelta.phase === undefined && (choiceDelta.content == null || typeof choiceDelta.content === "string");`],
      ['finalizeOpenAICompletionsToolCalls(output, {', `finalizeOpenAICompletionsToolCalls(output, {
terminalStreamComplete: options?.toolCallRecoveryAllowed === true && !toolCallRecoveryStreamState.refused && (finishReason === "toolUse" || finishReason === "stop" || !directMode && !finishReason && options?.sawStreamDONE?.() === true),
plainUnphasedText: toolCallRecoveryStreamState.plainUnphasedText,
nativeToolBlocks: new Set([...toolCallBlocksByIndex.values(), ...toolCallBlocksById.values()]),
makeCommentaryId: randomUUID,`],
    ],
  },
  streamOpenAICompletionsRequest: {
    hashes: ['fcb9dbafffd5a496ff1ba44f1b0827299cc6d374d887eee38b7ceaee123851bb'],
    edits: [['sawStreamDONE\n\t\t\t\t});\n\t\t\t\tif (discardCandidate)',
      'sawStreamDONE, toolCallRecoveryAllowed: !discardCandidate\n\t\t\t\t});\n\t\t\t\tif (discardCandidate)']],
  },
};
const candidateOwners = {
  runAgentFallbackCandidates: {
    hashes: ['c6fd4d6215a9dd140083e17607dc0169c49a7a1a3316e3255eed0bc1d80c1981'],
    edits: [['e.state.postCompactionModelAttempted||=n}});e.state.maintenanceAuthProfile',
      'e.state.postCompactionModelAttempted||=n},modelRoutingProvenance:m.modelRoutingProvenance,});e.state.maintenanceAuthProfile']],
  },
  runEmbeddedFallbackCandidate: {
    hashes: ['889250cff28abeafafd94747b1b683f6c5ac243eb495cff52ca931d7d0d5f2c6'],
    edits: [['t.pendingToolTasks.add(i);return r}:void 0};m.onSuccessfulAuthProfile',
      't.pendingToolTasks.add(i);return r}:void 0,modelRoutingProvenance:e.modelRoutingProvenance,};m.onSuccessfulAuthProfile']],
  },
};

function transformExactOwners(source, file, owners, { verifyOnly = false } = {}) {
  const parts = Object.entries(owners).map(([name, owner]) => ({
    name, owner, part: (owner.extract ?? extractFunction)(source, name),
  }));
  const missing = parts.find(({ part }) => !part);
  if (missing) throw new Error(`${file}: missing recovery owner ${missing.name}`);
  const changes = parts.flatMap(({ name, owner: { hashes, edits, async }, part }) => {
    const isPristine = body => hashes.includes(createHash('sha256').update(body).digest('hex'));
    const label = `${file}: ${name}`;
    if (async && source.slice(part.start - 6, part.start) !== 'async ')
      throw new Error(`${label}: async owner changed`);
    const apply = body => edits.reduce((current, [before, after]) => replaceUnique(current, before, after, label), body);
    if (isPristine(part.body)) {
      if (verifyOnly) throw new Error(`${label}: recovery is not applied`);
      return [{ start: part.start, end: part.end, text: apply(part.body) }];
    }
    const restored = edits.reduceRight((body, [before, after]) => replaceUnique(body, after, before, label), part.body);
    if (!isPristine(restored) || apply(restored) !== part.body)
      throw new Error(`${label}: historical or partial recovery; rebuild pristine runtime`);
    return [];
  });
  if (changes.length && changes.length !== parts.length) throw new Error(`${file}: partial native recovery topology`);
  return edit(source, changes);
}

const bundledProducerImports = {
  processCompletionsStream: [['reasoning_tag_text_partitioner', './internal/reasoning-tag-text-partitioner.mjs']],
  streamOpenAICompletionsRequest: [['openai_BVWgVpxj', './openai-BVWgVpxj.mjs'],
    ['openai_provider_client_DbYptgQi', './openai-provider-client-DbYptgQi.mjs']],
};
const bundledProducerAliases = ['randomUUID', 'asNonNegativeInteger', 'asNonNegativeFiniteNumber',
  'asPositiveFiniteNumber', 'isAzureOpenAICompatibleHost'].map(name => [name, new RegExp(`^${name}\\d+$`, 'u')]);

function verifyProducerBundle(source, bundle, names) {
  for (const name of names) {
    const owner = functionRange(bundle, name);
    const start = bundle.slice(owner.start - 6, owner.start) === 'async ' ? owner.start - 6 : owner.start;
    // Esbuild lowers these three imports to calls to the corresponding lazy module initializers.
    let normalized = bundle.slice(start, owner.end);
    for (const [module, file] of bundledProducerImports[name] ?? [])
      normalized = replaceUnique(normalized, `Promise.resolve().then(() => (init_${module}(), ${module}_exports))`,
        `import(${JSON.stringify(file)})`, `bundled ${name} import`);
    verifyBundledOwner(source, normalized, name, bundledProducerAliases);
  }
}

const bundledRecoveryAliases = {
  runPreparedEmbeddedLoop: ['getAdmittedRunDelegatedAuthority', 'resolveAdmittedRunActiveAssertion', 'log$2'],
  prepareAndDispatchEmbeddedRunAttempt: ['readRunOperatorAuthority', 'resolveAdmittedRunActiveAssertion', 'log$2'],
  resolveEmbeddedRunTerminal: ['isCompactionReplayCheckpoint', 'log$2'],
  prepareSettledTurnFinalization: ['formatErrorMessage', 'log$2'],
  streamAgentResponse: ['replaceCompactionReplayOwnerContent', 'appendTextDeltaToAssistantMessage'],
  dispatchAgentRunFromGateway: ['formatErrorMessage'],
};

function agentClass(source) {
  const assignment = one([...source.matchAll(/\bAgent\$1\s*=(?!=)\s*/g)], 'recovery Agent class');
  const start = assignment.index + assignment[0].length;
  const head = /class\s*\{/y;
  head.lastIndex = start;
  if (!head.test(source)) throw new Error('The recovery Agent class changed');
  const open = head.lastIndex - 1;
  const end = findMatchingDelimiter(source, open, '{', '}', 'recovery Agent class');
  return `function recoveryAgent() { return ${source.slice(start, end + 1)}; }`;
}

function verifyRecoveryBundleOwners(source, bundle, names) {
  for (const name of names) {
    if (name === 'createLoopConfig') {
      // Verify the complete class, including the caller that connects the method to runLoop.
      verifyBundledOwner(agentClass(source), agentClass(bundle), 'recoveryAgent');
      continue;
    }
    // Esbuild preserves each imported stem and only adds a disambiguating suffix.
    const aliases = (Object.hasOwn(bundledRecoveryAliases, name) ? bundledRecoveryAliases[name] : []).map(binding => [
      binding,
      new RegExp(`^${binding.replace(/\$\d+$/, '')}(?:\\$?\\d+)$`),
    ]);
    if (name === 'submitEmbeddedAttemptPrompt') {
      const sourceScopeAliases = new Set();
      for (const [, bindings] of bundle.matchAll(/^import\s*\{([^{}\n]*)\}\s*from\s*["']\.\/dist\/session-source-authority-B6UzfZWA\.mjs["']/gm)) {
        for (const binding of bindings.split(',')) {
          const imported = /^\s*m as (runWithSessionSourceScope\d+)\s*$/.exec(binding);
          if (imported) sourceScopeAliases.add(imported[1]);
        }
      }
      aliases.push(['runWithSessionSourceScope', { test: alias => sourceScopeAliases.has(alias) }]);
    }
    verifyBundledOwner(source, bundle, name, aliases);
  }
}

const CONTRACT = 'TOOL_CALL_FORMAT_RECOVERY_V2026_12_6';
const correctionPolicy = require('../../../plugins/extensions/runtime-services/contracts/tool-call-recovery-policy.json');

const { dispatchAgentRunFromGateway: dispatchOwner, ...runnerOwners } = {
  runPreparedEmbeddedLoop: {
    async: true,
    hashes: ["dfb958334ce7f9358cc38e158052ae1865ed5cbe45c4e072d5d60f18b5a7038a"],
    edits: [
      ["(S.length));const F=createEmbe", `(S.length));
const toolCallRecoveryRequestedLimit = r.config?.plugins?.entries?.['runtime-services']?.config?.toolCallRecoveryMaxRetries;
    const toolCallRecoveryLimit = toolCallRecoveryRequestedLimit === undefined ? ${correctionPolicy.defaultMaxRetries} : toolCallRecoveryRequestedLimit;
    const toolCallRecoveryState = { attempts: 0, claimed: false,
      maxRetries: Number.isSafeInteger(toolCallRecoveryLimit) && toolCallRecoveryLimit >= 0 &&
        toolCallRecoveryLimit <= ${correctionPolicy.maxRetries} ? toolCallRecoveryLimit : 0 };const F=createEmbe`],
      ["nChanges(r);try{f.mark(`cont", `nChanges(r);
try {try{f.mark(\`cont`],
      ["ountingEvent}};const terminalBase=n=>({rateLimitRetries", `ountingEvent
,toolCallRecovery: (r.modelRoutingProvenance?.stage === "initial" && r.modelRoutingProvenance?.selectionChanged !== true && !f && m.api === "openai-completions") ? createToolCallValidationRecovery({
 state: toolCallRecoveryState, observe: observeToolCallRecoveryResponse,
 resolve: facts => resolveToolCallRecovery(facts, toolCallRecoveryState.maxRetries),
 isInitialModel: model => (r.modelRoutingProvenance?.stage === "initial" && r.modelRoutingProvenance?.selectionChanged !== true && !f && m.api === "openai-completions") && model?.api === m.api && model?.provider === m.provider && model?.id === m.id && model?.baseUrl === m.baseUrl,
 isAborted: () => t.laneController.abortSignal.aborted || r.replyOperation?.sourceReplyDelivered === true,
 assertActive: () => { t.laneController.throwIfAborted(); y(); if (r.replyOperation?.sourceReplyDelivered === true) throw new Error("Tool-call correction cannot continue after terminal delivery"); },
 hasBudget: () => !isRunRetryBudgetExhausted(P),
 consumeBudget: () => { recordRunRetry(P, "recovery"); beginRunAttempt(P); },
 onDecision: (decision, available) => emitDiagnosticsTimelineEvent({ type: "mark", name: "model.recovery.decision", runId: r.runId, attributes: {decision: decision.action === "retry" && available ? "accepted" : "rejected", reason: TOOL_CALL_RECOVERY_REASON,detail: decision.action === "retry" && !available ? "run_budget_exhausted" : decision.reason, retryAttempt: toolCallRecoveryState.attempts, maxRetries: toolCallRecoveryState.maxRetries } }, {config: r.config}),
 onRetry: async () => {
const toolCallRecoveryEvent = { stream: "lifecycle", data: { phase: "progress", stage: "retrying", reason: TOOL_CALL_RECOVERY_REASON, retryAttempt: toolCallRecoveryState.attempts, maxRetries: toolCallRecoveryState.maxRetries, at: Date.now() } };
emitAgentEvent({ runId: r.runId, sessionKey: r.sessionKey, ...toolCallRecoveryEvent });
await r.onAgentEvent?.(toolCallRecoveryEvent);
} }) : undefined,}};const terminalBase=n=>({
toolCallRecoveryHandled: toolCallRecoveryState.claimed,rateLimitRetries`],
      ["))}catch(e){j.close();q.", `))}catch(e){
if (toolCallRecoveryState.claimed) throw e;j.close();q.`],
      ["nAttempt(S);const D=e.continueAft", `nAttempt(S);
const toolCallRecoveryHandled = toolCallRecoveryState.claimed;const D=!toolCallRecoveryHandled && (e.continueAft`],
      ["U.isTainted);if(D)return", "U.isTainted));if(D)return"],
      ["===`retry`){recordRunRetry(P,", `===\`retry\`){
if (toolCallRecoveryHandled) throw new Error("Tool-call format recovery cannot restart the native attempt");recordRunRetry(P,`],
      ["eRestart()){t.laneControl", `eRestart()){
if (toolCallRecoveryHandled) throw new Error("Tool-call correction cannot restart after a permission change");t.laneControl`],
      ["}=w;const Q=await recover", "}=w;const Q=toolCallRecoveryHandled ? ({ action: \"proceed\" }) : (await recover"],
      ["nAgentId:M});if(Q.action", "nAgentId:M}));if(Q.action"],
      ["me;const fe=await handleE", "me;const fe=toolCallRecoveryHandled ? ({ action: \"proceed\", thinkLevel: (()=>g.snapshot().thinkLevel)(), authRetryPending: false, emptyErrorRetries: ee, overloadProfileRotations: z, lastRetryFailoverReason: W, assistantProfileFailureReason: null }) : (await handleE"],
      ["onFallback});g.setThinkL", "onFallback}));g.setThinkL"],
      ["overyState:F});if(Ce.act", `overyState:F
,toolCallRecoveryHandled,});if(Ce.act`],
      ["sult:we}=Ce;return q.finish", `sult:we}=Ce;
if (toolCallRecoveryHandled) we.meta.modelFallbackStopReason ??= "tool_call_format_recovery";return q.finish`],
      ["?Z:void 0})}}catch(e){n.e=e}finally", `?Z:void 0})}
} catch (toolCallRecoveryError) {
if (toolCallRecoveryState.claimed) {
const toolCallRecoveryFailure = toolCallRecoveryError instanceof Error ? toolCallRecoveryError : new Error(String(toolCallRecoveryError), { cause: toolCallRecoveryError });
recordModelFallbackStop(toolCallRecoveryFailure);
throw toolCallRecoveryFailure;
}
throw toolCallRecoveryError;
}}catch(e){n.e=e}finally`],
    ],
  },
  prepareSettledTurnFinalization: {
    async: true,
    hashes: ["5594a73c6999e6799523e014b0800bb135229c685c16bd06b6440565a7b011ec"],
    edits: [
      ["ed:o,prompt:resolveSettled", "ed:o,prompt:e.toolCallRecoveryHandled ? null : (resolveSettled"],
      ["`function`}),observeSour", "`function`})),observeSour"],
    ],
  },
  resolveEmbeddedRunTerminal: {
    async: true,
    // 031 also projects its Goal receipt in this owner.
    hashes: ["7d7e80b49dbcd559dcc521dcddc86b3cb15d5de6941cc32ab849ec1645062f4f","6fefe7a6de88dc0925146e8e2c4eee203617782b1cc677eb3ddd2d33c3d280b8"],
    edits: [
      ["`);const T=!w&&!b;const[E,D]=", "`);const T=!e.toolCallRecoveryHandled && (!w&&!b);const[E,D]="],
      ["ionReason;if(I&&!b&&!h&&!", "ionReason;if (e.toolCallRecoveryHandled && (I&&!b&&!h&&!"],
      ["etected&&!x){r.beforeFinalizeRevisionAtte", `etected&&!x)) {
return completeEmbeddedRun({ ...({...e,continuationPending:C,payloadCount:v.payloadCount,payloadsForTerminalPath:_,emptyAssistantReplyIsSilent:x,intentionalTerminalCompletion:y}), payloadCount: 0, payloadsForTerminalPath: undefined,
prepared: { ...e.prepared, finalAssistantVisibleText: undefined, finalAssistantRawText: undefined },
emptyAssistantReplyIsSilent: false, intentionalTerminalCompletion: false, incompleteTurnFallbackSafe: false,
incompleteTurnText: "Agent response was rejected by the finalization hook after tool-call format recovery." });
}
if(I&&!b&&!h&&!f&&!n.clientToolCalls&&!n.yieldDetected&&!x){r.beforeFinalizeRevisionAtte`],
    ],
  },
  prepareAndDispatchEmbeddedRunAttempt: {
    async: true,
    hashes: ["4931f6d48bcf7310b081c25322f03c682a1cb8e80f1a7395d70459607d7724b9"],
    edits: [
      ["e.capability};copyChanne", "e.capability,toolCallRecovery: c.toolCallRecovery,};copyChanne"],
    ],
  },
  dispatchAgentRunFromGateway: {
    // 019 installs its execution settlement binding first.
    hashes: ["afc7379461fe966971f962c56a938a58aa31eb8c7c710cd9c67a0c59944c4c5b","1b52228c31755b7d8a6d6fd6b23eb3c45e1bad69d52094d65a55b382187bfe4f"],
    edits: [
      ["logGateway);const n=e.assertSett", `logGateway);
const toolCallRecoveryIncognito = t.incognito;const n=e.assertSett`],
      [":u,summary:u===`timeout`?`aborted`:u===`error`?`failed`:`completed`,...u===`err", ":u,summary:u === \"timeout\" ? \"aborted\" : u === \"error\" ? projectToolCallRecoveryFailureSummary(t, readAgentRunTerminalError(t), e.abortController.signal.aborted || toolCallRecoveryIncognito) : \"completed\",...u===`err"],
    ],
  },
};
const promptOwner = {
  async: true,
  hashes: ['14963f7c71e727542222307bb44ea8817249a0e6ec67bedf62fa43e4115f39d9'],
  edits: [
    [
      'if(h)e.setNextUserMessagePersistence?.(`runtime`);try{const n=e.runtimeContextMessage',
      'if(h)e.setNextUserMessagePersistence?.(`runtime`);const toolCallRecovery = n.toolCallRecovery;\n' +
        'let toolCallRecoveryCleanup;\ntry{\ntoolCallRecoveryCleanup = ' +
        'installToolCallValidationRecovery(t.agent, toolCallRecovery);const n=e.runtimeContextMessage',
    ],
    [
      'finally{if(h)e.setNextUserMessagePersistence?.(`normal`);m();f()}}',
      'finally{if(h)e.setNextUserMessagePersistence?.(`normal`);toolCallRecoveryCleanup?.();\nm();f()}}',
    ],
  ],
};

const CORE_STREAM_EDITS = [
  [
    'let E;try{const a=p(t.model,f,{...t,apiKey:m,',
    'let E;try{const toolCallRecoveryConfig = t;\n' +
      'const toolCallRecoveryProviderOptions = toolCallRecoveryConfig.toolCallRecovery ? { ...toolCallRecoveryConfig } : undefined;\n' +
      'if (toolCallRecoveryProviderOptions) delete toolCallRecoveryProviderOptions.toolCallRecovery;\n' +
      'const a=p(t.model,f,{...(toolCallRecoveryProviderOptions ?? t),apiKey:m,',
  ],
  [
    'abortFailedResponse(c);const l=isResponsesOutputLimitToolCallError(c);if(l)await C;const u=remainingFragment(c);',
    'abortFailedResponse(c);\n' +
      'const toolCallRecoveryHandoff = toolCallRecoveryProviderOptions && !a && e === i && x.size === 0 && d === 0 && S.length === 0 && !n?.aborted' +
      ' ? await prepareToolCallValidationHandoff(toolCallRecoveryConfig, i,' +
      ' {executedCount: x.size, committedCount: d, batchCount: S.length, aborted: false, signal: n}) : undefined;' +
      'const l=isResponsesOutputLimitToolCallError(c);if(l)await C;const u=remainingFragment(toolCallRecoveryHandoff?.message ?? c);',
  ],
  [
    'return{message:p,executedIds:x,batches:S,continuationRequired:m}',
    'return{toolCallRecoveryFeedback: toolCallRecoveryHandoff?.feedback, toolCallRecoveryModel: toolCallRecoveryHandoff?.model,' +
      'toolCallRecoveryModelOwner: toolCallRecoveryHandoff ? toolCallRecoveryConfig.model : undefined,' +
      'message:p,executedIds:x,batches:S,continuationRequired:m}',
  ],
];

const rejectStoppedRecovery =
  'if (b.toolCallRecoveryFeedback) throw new Error("Tool-call correction was stopped by native turn policy");\n';

const CORE_LOOP_EDITS = [
  [
    'await l.shouldStopAfterTurn?.({message:x,toolResults:D,context:e.context,newMessages:t})){await i({type:`agent_end`,messages:t});',
    'await l.shouldStopAfterTurn?.({message:x,toolResults:D,context:e.context,newMessages:t})){' +
      rejectStoppedRecovery + 'await i({type:`agent_end`,messages:t});',
  ],
  [
    'if(O?.stop){await commitPendingMessages();await i({type:`agent_end`,messages:t});return t}}g=await l.getFollowUpMessages',
    'if(O?.stop){await commitPendingMessages();' + rejectStoppedRecovery +
      'await i({type:`agent_end`,messages:t});return t}\n' +
      'if (b.toolCallRecoveryFeedback) {\n' +
      'if (b.toolCallRecoveryModelOwner !== l.model) throw new Error("Tool-call correction model owner changed before continuation");\n' +
      'assertToolCallValidationModel(b.toolCallRecoveryModel, l.model); g.push(b.toolCallRecoveryFeedback); }' +
      '}g=await l.getFollowUpMessages',
  ],
];

const CORE_CONFIG_EDITS = [
  [
    'const i={toolInterruptions:this.toolInterruptions,model:this.mutableState.model,',
    'const i={toolCallRecovery: readToolCallValidationRecovery(this),' +
      'toolInterruptions:this.toolInterruptions,model:this.mutableState.model,',
  ],
];

// Locate the method without building a full AST of the Gateway bundle.
function extractRecoveryLoopConfig(source, name) {
  const blockStart = /\s*\{/y;
  const matches = [];
  for (const hit of source.matchAll(/(?<![\w$.])createLoopConfig\(/g)) {
    const start = hit.index;
    const close = findMatchingDelimiter(source, start + name.length, '(', ')', name);
    blockStart.lastIndex = close + 1;
    if (!blockStart.test(source)) continue;
    const end = findMatchingDelimiter(source, blockStart.lastIndex - 1, '{', '}', name) + 1;
    const text = source.slice(start, end);
    const method = parse('function ' + text);
    if (method.parseDiagnostics.length || !ts.isFunctionDeclaration(one(method.statements, name)))
      throw new Error('Native Agent config method changed');
    matches.push({ start, end, body: text });
  }
  return matches.length ? one(matches, 'native Agent config method') : null;
}

const coreOwners = {
  streamAgentResponse: {
    async: true,
    hashes: ['65416a02966a9c19f60fc1d0a02bd8a5dff0fe3ff472b6654d724a59539201c4'],
    edits: CORE_STREAM_EDITS,
  },
  runLoop: {
    async: true,
    hashes: ['f51791d6116864e9ea2cd20912ac2b222fd258fe09d87bdcafd2b24924ab910e'],
    edits: CORE_LOOP_EDITS,
  },
  createLoopConfig: {
    extract: extractRecoveryLoopConfig,
    hashes: ['128b37be9e4a2a1be8ed5a9c29c125dbdabfc1e7990bb949d7c35d461d820fb7'],
    edits: CORE_CONFIG_EDITS,
  },
};
const supportModules = ['policy.mjs', 'loop.mjs', 'facts.mjs'];
const supportName = module => `tool-call-recovery-${module}`;
const supportSource = (repoRoot, module) =>
  path.join(repoRoot, 'plugins/extensions/runtime-services/tool-call-recovery', module);

function recoveryTargets(root) {
  const dependency = resolveNativeProviderTransportArtifact(root, { required: true });
  const dist = file => path.join(root, 'dist', file);
  return [
    {
      file: dependency.file,
      owners: producerOwners,
      verifyBundle: verifyProducerBundle,
      bindings: [['facts.mjs', ['projectToolCallRecoveryRejectionFeedback']]],
    },
    {
      file: dist('embedded-agent-B47UGHMf.mjs'),
      owners: runnerOwners,
      bindings: [
        ['policy.mjs', ['resolveToolCallRecovery', 'TOOL_CALL_RECOVERY_REASON']],
        ['loop.mjs', ['createToolCallValidationRecovery']],
        ['facts.mjs', ['observeToolCallRecoveryResponse']],
      ],
    },
    {
      file: dist('agent-runner-run-CT09X9Lb.mjs'),
      owners: candidateOwners,
      bindings: [],
    },
    {
      file: dist('attempt-transcript-helpers-BiWXK6jz.mjs'),
      owners: { submitEmbeddedAttemptPrompt: promptOwner },
      bindings: [['loop.mjs', ['installToolCallValidationRecovery']]],
    },
    {
      file: dist('agent-core-aFORhQ5F.mjs'),
      owners: coreOwners,
      bindings: [['loop.mjs', [
        'readToolCallValidationRecovery', 'prepareToolCallValidationHandoff', 'assertToolCallValidationModel',
      ]]],
    },
    {
      file: dist('agent-turn-service-CDGbw1rS.mjs'),
      owners: { dispatchAgentRunFromGateway: dispatchOwner },
      bindings: [['policy.mjs', ['projectToolCallRecoveryFailureSummary']]],
    },
  ];
}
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
function bindSupport(source, root, { file, bindings }, verifyOnly) {
  if (!bindings.length) return source;
  const nativeImports = parse(source).statements.filter(ts.isImportDeclaration);
  let prefix = '';
  for (const [module, names] of bindings) {
    const name = supportName(module);
    const relative = path.relative(path.dirname(file), path.join(root, 'dist', 'native-support', name))
      .replaceAll('\\', '/');
    const specifier = relative.startsWith('.') ? relative : `./${relative}`;
    const imports = nativeImports.filter(node => node.moduleSpecifier.text === specifier);
    const clause = imports[0]?.importClause;
    if (
      imports.length === 1 &&
      clause &&
      !clause.name &&
      !clause.isTypeOnly &&
      ts.isNamedImports(clause.namedBindings) &&
      clause.namedBindings.elements.every(node => !node.propertyName && !node.isTypeOnly) &&
      clause.namedBindings.elements.map(node => node.name.text).join(',') === names.join(',')
    )
      continue;
    if (verifyOnly || source.includes(`native-support/${name}`))
      throw new Error(`${file}: missing or partial recovery support import`);
    prefix = `import { ${names.join(', ')} } from ${JSON.stringify(specifier)};\n` + prefix;
  }
  return prefix + source;
}

function processTargets(root, options, verifyOnly) {
  const repoRoot = options.repoRoot ?? path.resolve(__dirname, '../../..');
  const bundlePath = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundlePath);
  const targets = recoveryTargets(root).map(target => ({ ...target, original: readRuntimeTextFile(target.file) }));
  const typeFile = path.join(root, 'dist', 'channel-core-M5LAlanp.d.ts');
  const typeSource = readRuntimeTextFile(typeFile);
  const states = [
    ...targets.map(target => target.original.includes(CONTRACT)),
    typeSource.includes('"tool_call_format_recovery"'),
  ];
  const current = states.every(Boolean);
  if (states.some(Boolean) && !current)
    throw new Error('Historical or partial recovery target set; rebuild pristine runtime');
  if ((bundled || verifyOnly) && !current)
    throw new Error('Recovery is not completely applied to source targets');
  for (const module of supportModules) {
    if (current) nativeSupportModule(root, supportName(module), supportSource(repoRoot, module), true);
    else if (fs.existsSync(path.join(root, 'dist', 'native-support', supportName(module))))
      throw new Error('Historical or partial tool-call recovery support; rebuild pristine runtime');
  }
  const changes = targets.map(target => {
    const { file, original, owners } = target;
    assertCurrentPatchContract(original, CONTRACT, file, false);
    const patched = transformExactOwners(original, file, owners, { verifyOnly: current });
    const next = bindSupport(patched, root, target, current);
    return { file, original, next: current ? next : `// ${CONTRACT}\n${next}` };
  });
  changes.push({ file: typeFile, original: typeSource, next: transformResultTypes(typeSource, current) });
  if (bundled) {
    const bundle = readRuntimeTextFile(bundlePath);
    assertCurrentPatchContract(bundle, CONTRACT, bundlePath, false);
    const support = new Map(supportModules.map(module => [module, fs.readFileSync(supportSource(repoRoot, module), 'utf8')]));
    for (const { file, original, owners, bindings, verifyBundle = verifyRecoveryBundleOwners } of targets) {
      verifyBundle(original, bundle, Object.keys(owners));
      for (const [module] of bindings) {
        verifyNativeSupportBindings(bundle, support.get(module), findMatchingDelimiter,
          { module: supportName(module), owner: path.basename(file) });
      }
    }
  }
  if (current) return [];
  // Pure-read validation of every native/support target precedes all writes;
  // the existing patch transaction snapshots the independently loaded SDK too.
  for (const module of supportModules)
    nativeSupportModule(root, supportName(module), supportSource(repoRoot, module));
  return changes.flatMap(({ file, original, next }) =>
    writeIfChanged(file, original, next) ? [path.relative(root, file)] : [],
  );
}
module.exports = {
  applyPatch: (root, options = {}) => processTargets(root, options, false),
  verifyPatch: (root, options = {}) => processTargets(root, options, true),
};
