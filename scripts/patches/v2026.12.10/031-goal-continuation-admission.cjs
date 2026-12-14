'use strict';

// Capability: conditional backend Goal continuation with a durable exact predecessor receipt.
// Target: OpenClaw 2026.12.10 controller admission and SQLite lifecycle projection.
// Scope: the closed agent request, final run receipt, current Goal entry and automatic producer.
// Safety: controller ownership and worker commit govern admission and publication.
// Remove when: native backend ingress exposes equivalent conditional acceptance and receipts.
const fs = require('node:fs');
const path = require('node:path');
const { verifyNativeSupportBindings } = require('../../openclaw/native-support-contract.cjs');
const {
  assertCurrentPatchContract,
  findMatchingDelimiter,
  nativeSupportModule,
  writeIfChanged,
} = require('./_patch-utils.js');
const { functionRange } = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_GOAL_CONTINUATION_ADMISSION_V2026_12_10';
const SUPPORT = 'goal-controller-continuation.mjs';
const SUPPORT_SOURCE = path.resolve(__dirname, '../../../src/main/openclaw/runtime/native-support', SUPPORT);
const AUTOMATIC_PRODUCER = 'enqueueGoalContinuation';
const TARGETS = {
  schema: 'dist/src-COLJZT04.mjs',
  automaticProducer: 'dist/agent-runner-run-BbaBcqWm.mjs',
  turn: 'dist/agent-turn-service-BNVeIGOc.mjs',
  terminal: 'dist/session-entry-patch-operation-CmKYhrcs.mjs',
  registry: 'dist/subagent-registry-o6rom2RN.mjs',
  describe: 'dist/sessions-read-c1oWdy0R.mjs',
  private: 'dist/session-entry-projection-D_zh-rfo.mjs',
  reply: 'dist/embedded-agent-QjI5BNOR.mjs',
  replyMetadata: 'dist/run-entry-C0-JKBAC.mjs',
  backendTerminal: 'dist/lifecycle-DoXyi7PN.mjs',
};

const GOAL_SCHEMA = `const GoalContinuationSchema = closedObject({
  goalId: NonEmptyString,
  predecessorRunId: NonEmptyString,
  automatic: Type.Literal(true),
  maxAutomaticContinuations: Type.Integer({ minimum: 0, maximum: 1000 }),
});
const AgentParamsSchema = closedObject({
  goalContinuation: Type.Optional(GoalContinuationSchema),`;
const GENERATED_VALIDATOR = `const validateAgentParams = /* @__PURE__ */ createProtocolValidator(AgentParamsSchema, function isConditionalGoalAgentParams(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'goalContinuation')) return isAgentParams(value);
  const { goalContinuation, ...base } = Object.getOwnPropertyDescriptors(value);
  return (value.goalContinuation === undefined || Value.Check(GoalContinuationSchema, value.goalContinuation)) &&
    isAgentParams(Object.create(Object.getPrototypeOf(value), base));
}, function validateGoalContinuationEnvelope(value) {
  if (value?.goalContinuation === undefined) return;
  if (typeof value.sessionKey !== 'string' || !value.sessionKey.trim() ||
      typeof value.expectedExistingSessionId !== 'string' || !value.expectedExistingSessionId.trim() ||
      typeof value.expectedExistingSessionLifecycleRevision !== 'string' ||
      value.suppressPromptPersistence !== true || value.modelRun === true || value.lane === 'subagent') {
    return { keyword: 'goalContinuation', instancePath: '/goalContinuation',
      message: 'requires an exact existing session and an automatic main run without prompt persistence' };
  }
});`;
const PREACCEPT = [
  'T?.markAccepted(e.runId);',
  'e.markAgentRunAccepted(true);',
  'E=void 0;',
  'setGatewayDedupeEntries({dedupe:e.context.dedupe,keys:e.agentDedupeKeys,entry:{ts:Date.now(),ok:true,payload:{...W,controlUiVisible:r,dedupeKeys:e.agentDedupeKeys,ownerConnId:e.ownerConnId,ownerDeviceId:e.ownerDeviceId}}});',
  'R=void 0;',
  'f=false;',
  'e.io.emitAcceptance([true,W,void 0],{runId:e.runId});',
  'S.armCancellation();',
].join('');
const GOAL_ACCEPTANCE = `const publishGoalAcceptance = () => {
  ${PREACCEPT}
};
if (!e.request.goalContinuation) publishGoalAcceptance();
else {
  const goalAdmission = await commitControllerGoalContinuation({
    ...e, lifecycleStorePath: u, admission: m, sourceInput: h.entry?.input, goalSignal: h.controller.signal,
    assertGoalOwnerCurrent: () => {
      assertInputOwnerCurrent();
      e.assertGatewayWorkAdmissionAllowed();
      S.authority?.signal?.throwIfAborted();
    },
  }, goalControllerOwners, W, publishGoalAcceptance).catch(error => {
    if (error instanceof SessionMutationAuthorizationChangedError) return { deferred: error.error };
    throw error;
  });
  if (goalAdmission?.deferred) return O(goalAdmission.deferred);
  if (goalAdmission) {
    await cleanupPreaccept();
    e.markAgentRunAccepted(true);
    e.io.emitAcceptance([true, {
      runId: goalAdmission.runId, sessionKey: goalAdmission.sessionKey,
      agentId: goalAdmission.agentId, status: 'accepted', acceptedAt: goalAdmission.acceptedAt,
      goalContinuation: { ...goalContinuationReceipt(goalAdmission), replayed: true },
    }, undefined], { cached: true, runId: goalAdmission.runId });
    return;
  }
}`;
const TURN_BINDINGS = `import { commitControllerGoalContinuation, goalContinuationReceipt } from './native-support/${SUPPORT}';
import { V as goalCompetingWork, G as withGoalSource, B as goalQueuedWork } from './session-controller.lifecycle-Djrf3u7c.mjs';
import { hasGoalControllerHandoff, prepareGoalControllerHandoff } from './subagent-registry-o6rom2RN.mjs';
const goalControllerOwners = {
  admissionError: error => new SessionMutationAuthorizationChangedError(error),
  competingWork: goalCompetingWork, queuedWork: goalQueuedWork,
  hasHandoff: hasGoalControllerHandoff, prepareHandoff: prepareGoalControllerHandoff,
  patchEntry: patchSessionEntryTarget, withSource: withGoalSource,
};`;
const HANDOFF = `async function prepareGoalControllerHandoff() {
  await subagentRestorer.restoreOnce(true);
}
function hasGoalControllerHandoff(sessionKey, agentId) {
  const requesterRuns = new Map(Array.from(getSubagentRunsForRequesterSession(sessionKey), entry => [entry.runId, entry]));
  if (listUnsettledRequesterChildrenInRuns({ requesterSessionKey: sessionKey, requesterAgentId: agentId, runs: requesterRuns }).length) return true;
  const belongs = entry => entry.requesterSessionKey === sessionKey && resolveRecordedRequester(entry) === agentId &&
    entry.collect !== true && entry.expectsCompletionMessage === true;
  for (const entry of subagentLifecycleController.runtimeRuns.values()) {
    if (belongs(entry) && (hasPendingRequesterSettlement(subagentLifecycleController, entry) ||
      subagentLifecycleController.pendingRequesterTransfers.has(getSubagentRunRuntimeKey(entry)))) return true;
  }
  for (const entry of requesterRuns.values()) {
    if (!belongs(entry) || entry.suppressCompletionDelivery === true ||
      !isRequesterCompletionCohortCurrent(entry, getLatestLiveSubagentRunByChildSessionKey)) continue;
    if (entry.requesterSettleWake?.status === 'pending' || entry.requesterSettleWake?.status === 'dispatching' ||
      (!entry.killIntent && !entry.killReconciliation &&
        (entry.delivery?.status === 'pending' || entry.delivery?.status === 'in_progress'))) return true;
  }
  return false;
}
export { hasGoalControllerHandoff, prepareGoalControllerHandoff };`;
const TERMINAL_INSERTION = 'if(r&&Object.keys(m).length>0)m.providerReview=r.review;';
const PAUSE = '(m.status===`failed`||m.status===`timeout`||g)&&e.goal?.status===`active`&&e.goal.updatedAt<=h';
const PAUSE_WRITE = 'm.goal=buildUpdatedSessionGoalStatus(e,{status:`paused`,note:g?`Paused after an interruption. Resume to continue.`:`Paused after an error. ${m.lastRunError??(m.status===`timeout`?`Run timed out.`:`Run failed.`)}`},h);';
const DESCRIPTION = [
  'n(true,{session:f.present(m,u)})',
  'session:t.present(m,u),',
];

function transform(source, kind, file) {
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const current = source.includes(CONTRACT);
  const once = (before, after) => {
    if (!current && source.includes(after)) throw new Error(`${file}: unmarked Goal ${kind} owner seam`);
    const expected = current ? after : before;
    const start = source.indexOf(expected);
    if (start < 0 || source.indexOf(expected, start + expected.length) >= 0)
      throw new Error(`${file}: Goal ${kind} owner seam changed or is partial`);
    if (!current) source = source.slice(0, start) + after + source.slice(start + before.length);
  };
  const prepend = statement => {
    if (current) {
      const seam = `// ${CONTRACT}\n${statement}\n`;
      if (source.split(seam).length !== 2 || source.split(statement).length !== 2)
        throw new Error(`${file}: Goal ${kind} native owner import changed`);
    } else {
      if (source.includes(statement)) throw new Error(`${file}: unmarked Goal ${kind} owner import`);
      source = `${statement}\n${source}`;
    }
  };
  switch (kind) {
    case 'schema':
      once('const AgentParamsSchema=closedObject({', GOAL_SCHEMA);
      once('const validateAgentParams=/* @__PURE__ */ createProtocolValidator(AgentParamsSchema,isAgentParams);', GENERATED_VALIDATOR);
      break;
    case 'turn': {
      const preserve = 'freshEntry:e,initialEntry:f,';
      once(preserve, `${preserve}\n  preserveGoalPredecessor: x.goalContinuation !== undefined,`);
      once('const M=p&&u&&!D&&A===e.freshEntry?.sessionId;', 'const M = !e.preserveGoalPredecessor && p && u && !D && A === e.freshEntry?.sessionId;');
      once(PREACCEPT, GOAL_ACCEPTANCE);
      prepend(TURN_BINDINGS);
      break;
    }
    case 'terminal':
      once(TERMINAL_INSERTION, `${TERMINAL_INSERTION}\n  if (Object.keys(m).length > 0) Object.assign(m, projectGoalContinuationTerminal(e, t, n, d ?? u));`);
      once(`${PAUSE})${PAUSE_WRITE}`, `${PAUSE}) {
  if (isRecoverableGoalFailure(t.canonicalKey, t.event, m)) {
    m.goalContinuationTerminal = { ...m.goalContinuationTerminal, retryableFailure: true };
  } else ${PAUSE_WRITE}
}`);
      prepend(`import { projectGoalContinuationTerminal, isRecoverableGoalFailure } from './native-support/${SUPPORT}';`);
      break;
    case 'registry': {
      const anchor = 'function retireSupersededSubagentRun(e,t,n){';
      once(anchor, `${HANDOFF}\n${anchor}`);
      break;
    }
    case 'describe':
      once(DESCRIPTION[0], 'n(true, { session: { ...f.present(m, u), goalContinuation: describeGoalContinuation(m.entry) } })');
      once(DESCRIPTION[1], 'session: { ...t.present(m, u), goalContinuation: describeGoalContinuation(m.entry) },');
      prepend(`import { describeGoalContinuation } from './native-support/${SUPPORT}';`);
      break;
    case 'private':
      once('const SESSION_ENTRY_PRIVATE_CLEAR_PATCH={', 'const SESSION_ENTRY_PRIVATE_CLEAR_PATCH = {\n  goalContinuationTerminal: undefined, goalContinuationAccepted: undefined,');
      once('const PRIVATE_SESSION_ENTRY_KEYS=[', `const PRIVATE_SESSION_ENTRY_KEYS = [\n  'goalContinuationTerminal', 'goalContinuationAccepted',`);
      break;
    case 'reply':
      once('incompleteTurnText:MISSING_REPLY_NOTICE_TEXT,', `incompleteTurnText: MISSING_REPLY_NOTICE_TEXT,\n  replyGenerationExhausted: e.attemptAssistant?.content?.some(block => block?.type === 'thinking' && ((typeof block.thinking === 'string' && block.thinking.trim().length > 0) || (typeof block.thinkingSignature === 'string' && block.thinkingSignature.length > 0))) === true,`);
      once('incompleteTurnText:M,', `incompleteTurnText: M,\n  replyGenerationExhausted: Boolean(!E && D && O === 'emptyResponseAttempts' && r[O] >= 1 && e.attemptAssistant?.stopReason === 'toolUse' && F && !I),`);
      once('terminalPresentation:e.terminalToolPresentation!==void 0', 'terminalPresentation: e.terminalToolPresentation !== void 0,\n  ...(e.replyGenerationExhausted === true ? { replyGenerationExhausted: true } : {}),');
      once('finalAssistantRawText:_?void 0:e.prepared.finalAssistantRawText,', 'finalAssistantRawText: _ ? void 0 : e.prepared.finalAssistantRawText,\n  ...(e.replyGenerationExhausted === true ? { replyGenerationExhausted: true } : {}),');
      break;
    case 'replyMetadata':
      once('const c={terminalReply:r};', 'const c = { terminalReply: r, ...(t.replyGenerationExhausted === true && t.error?.replyGenerationExhausted === true ? { replyGenerationExhausted: true } : {}) };');
      break;
    case 'backendTerminal':
      once('...l?{terminalReply:l}:{},', `...l ? { terminalReply: l } : {},\n  ...(t === 'error' && n.metadata.replyGenerationExhausted === true ? { replyGenerationExhausted: true } : {}),`);
      break;
    case 'automaticProducer': {
      // This producer is shared by the main reply, followup queue and requester
      // return. Manual Goal resume uses ordinary chat admission.
      functionRange(source, AUTOMATIC_PRODUCER);
      const anchor = `async function ${AUTOMATIC_PRODUCER}(e){`;
      once(anchor, `${anchor}\n  if (usesConditionalGoalContinuation(e.sessionKey)) return false;`);
      prepend(`import { usesConditionalGoalContinuation } from './native-support/${SUPPORT}';`);
      break;
    }
    default:
      throw new Error(`Unknown Goal native owner ${kind}`);
  }
  return current ? source : `// ${CONTRACT}\n${source}`;
}

function verifyBundle(source) {
  verifyNativeSupportBindings(source, fs.readFileSync(SUPPORT_SOURCE, 'utf8'), findMatchingDelimiter);
  const validator = /\bvalidateAgentParams = (?:\/\* @__PURE__ \*\/ )?createProtocolValidator\d*\(AgentParamsSchema, function isConditionalGoalAgentParams\(/g;
  const validateEnvelope = /\}, function validateGoalContinuationEnvelope\(/;
  const schema = /\bAgentParamsSchema = closedObject\d*\(\{\s*goalContinuation: (Type\d*|typebox_exports)\.Optional\(GoalContinuationSchema\)/g;
  const condition = /\bGoalContinuationSchema = closedObject\d*\(\{\s*goalId: NonEmptyString,\s*predecessorRunId: NonEmptyString,\s*automatic: (Type\d*|typebox_exports)\.Literal\(true\),\s*maxAutomaticContinuations: \1\.Integer\(\{ minimum: 0, maximum: (?:1e3|1000) \}\)\s*\}\)/g;
  const schemas = [...source.matchAll(schema)];
  const conditions = [...source.matchAll(condition)];
  const bundledType = /\/\/ [^\n]*node_modules\/typebox\/build\/typebox\.mjs\s+var typebox_exports = \{\};\s*__export\(typebox_exports, \{[^}]+\bOptional: \(\) => Optional\d*\b/u;
  const bundledValue = /\/\/ [^\n]*node_modules\/typebox\/build\/value\/value\.mjs\s+var value_exports = \{\};\s*__export\(value_exports, \{[^}]+\bCheck: \(\) => Check\d*\b/u;
  const conditionOwner = functionRange(source, 'isConditionalGoalAgentParams');
  const conditionValidator = conditionOwner.text;
  const receiver = /\b(Value\d*|value_exports)\.Check\(GoalContinuationSchema, value\.goalContinuation\)/u.exec(conditionValidator)?.[1];
  if ([...source.matchAll(validator)].length !== 1 || schemas.length !== 1 || conditions.length !== 1 ||
      !validateEnvelope.test(source.slice(conditionOwner.end - 1, conditionOwner.end + 60)) ||
      schemas[0][1] !== conditions[0][1] || !receiver ||
      (schemas[0][1] === 'typebox_exports' && !bundledType.test(source)) ||
      (receiver === 'value_exports' && !bundledValue.test(source)))
    throw new Error('Bundled conditional Goal validator is not connected to the agent schema');
  const owners = {
    isConditionalGoalAgentParams: [/Object\.hasOwn\(value, "goalContinuation"\)/, /\.Check\(GoalContinuationSchema, value\.goalContinuation\)/, /isAgentParams\(Object\.create\(/],
    validateGoalContinuationEnvelope: [
      /\.goalContinuation === void 0\) return;/,
      /typeof (value\d*)\.sessionKey !== "string" \|\| !\1\.sessionKey\.trim\(\) \|\| typeof \1\.expectedExistingSessionId !== "string" \|\| !\1\.expectedExistingSessionId\.trim\(\)/,
      /typeof (value\d*)\.expectedExistingSessionLifecycleRevision !== "string" \|\| \1\.suppressPromptPersistence !== true \|\| \1\.modelRun === true \|\| \1\.lane === "subagent"/,
    ],
    buildAgentSessionPatch: [/^function buildAgentSessionPatch\((e\d*)\) \{[\s\S]*?const M\d* = !\1\.preserveGoalPredecessor && p\d* && u\d* && !D\d* && A\d* === \1\.freshEntry\?\.sessionId;/],
    createAgentTurnService: [/preserveGoalPredecessor: x\d*\.goalContinuation !== void 0/],
    prepareAgentRunDispatch: [
      /await commitControllerGoalContinuation\(/,
      /sourceInput: (h\d*)\.entry\?\.input,\s*goalSignal: \1\.controller\.signal/,
      /admission: m\d*\b/,
      /^function prepareAgentRunDispatch\((e\d*)\) \{[\s\S]*?\b(S\d*) = await retainAgentTurnOperatorRun\([\s\S]*?assertGoalOwnerCurrent: \(\) => \{\s*assertInputOwnerCurrent\(\);\s*\1\.assertGatewayWorkAdmissionAllowed\(\);\s*\2\.authority\?\.signal\?\.throwIfAborted\(\);\s*\}/,
      /}, goalControllerOwners, W\d*, publishGoalAcceptance\)/,
      /goalContinuationReceipt\(goalAdmission\)/,
    ],
    projectSessionLifecyclePatch: [
      /^function projectSessionLifecyclePatch\((e\d*), (t\d*)\) \{[\s\S]*?Object\.keys\((m\d*)\)\.length > 0\) Object\.assign\(\3, projectGoalContinuationTerminal\(\1, \2, n\d*, d\d* \?\? u\d*\)\)/,
      /isRecoverableGoalFailure\((t\d*)\.canonicalKey, \1\.event, (m\d*)\)\) \{\s*\2\.goalContinuationTerminal = \{\s*\.\.\.\2\.goalContinuationTerminal,\s*retryableFailure: true\s*\};\s*\} else \2\.goal = buildUpdatedSessionGoalStatus\(/,
    ],
    prepareGoalControllerHandoff: [/await subagentRestorer\.restoreOnce\(true\)/],
    hasGoalControllerHandoff: [
      /const (requesterRuns\d*) = new Map\(Array\.from\(getSubagentRunsForRequesterSession\d*\((sessionKey\d*)\)/,
      /listUnsettledRequesterChildrenInRuns\(\{ requesterSessionKey: sessionKey\d*, requesterAgentId: agentId\d*, runs: requesterRuns\d* \}\)/,
      /of requesterRuns\d*\.values\(\)/,
      /\.pendingRequesterTransfers\.has\(/,
      /requesterSettleWake\?\.status === "dispatching"/,
    ],
    resolveEmbeddedRunTerminal: [/replyGenerationExhausted: e\d*\.attemptAssistant\?\.content\?\.some\(\((block\d*)\) => \1\?\.type === "thinking" && \(typeof \1\.thinking === "string" && \1\.thinking\.trim\(\)\.length > 0 \|\| typeof \1\.thinkingSignature === "string" && \1\.thinkingSignature\.length > 0\)\) === true/, /replyGenerationExhausted: Boolean\(!E\d* && D\d* && (O\d*) === "emptyResponseAttempts" && r\d*\[\1\] >= 1 && e\d*\.attemptAssistant\?\.stopReason === "toolUse" && F\d* && !I\d*\)/],
    completeEmbeddedRun: [/terminalPresentation: (e\d*)\.terminalToolPresentation !== void 0,\s*\.\.\.\1\.replyGenerationExhausted === true \? \{ replyGenerationExhausted: true \}/, /finalAssistantRawText:[^\n]+,\s*\.\.\.e\d*\.replyGenerationExhausted === true \? \{ replyGenerationExhausted: true \}/],
    buildRunEntryTerminal: [/(t\d*)\.replyGenerationExhausted === true && \1\.error\?\.replyGenerationExhausted === true \? \{ replyGenerationExhausted: true \}/],
    createAgentCommandLifecycle: [/const emitTerminalPhase = \(([\w$]+), ([\w$]+), [^\n]+\) => \{[\s\S]+?\.\.\.\1 === "error" && \2\.metadata\.replyGenerationExhausted === true \? \{ replyGenerationExhausted: true \}/],
    enqueueGoalContinuation: [/^function enqueueGoalContinuation\(([\w$]+)\) \{\s*if \(usesConditionalGoalContinuation\(\1\.sessionKey\)\) return false;/],
  };
  for (const [owner, bindings] of Object.entries(owners)) {
    const { text } = functionRange(source, owner);
    if (bindings.some(binding => !binding.test(text)))
      throw new Error(`Bundled Goal continuation binding changed: ${owner}`);
  }
  const scopes = [
    ['goalControllerOwners', '{', '}', /\b(?:competingWork: (?:goalCompetingWork|isCompetingSessionControllerWorkActive)|queuedWork: (?:goalQueuedWork|hasSessionControllerQueuedWork)|hasHandoff: hasGoalControllerHandoff|prepareHandoff: prepareGoalControllerHandoff|patchEntry: patchSessionEntryTarget|withSource: (?:withGoalSource|withSessionControllerSource))\d*\b/g, 6],
    ['sessionByKeyReadHandlers', '{', '}', /describeGoalContinuation\(m\d*\.entry\)/g, 2],
    ['SESSION_ENTRY_PRIVATE_CLEAR_PATCH', '{', '}', /goalContinuation(?:Terminal|Accepted): void 0/g, 2],
    ['PRIVATE_SESSION_ENTRY_KEYS', '[', ']', /"goalContinuation(?:Terminal|Accepted)"/g, 2],
  ];
  for (const [owner, open, close, binding, count] of scopes) {
    const prefix = `${owner} = ${open}`;
    const start = source.indexOf(prefix);
    if (start < 0 || source.indexOf(prefix, start + 1) >= 0)
      throw new Error(`Bundled Goal continuation owner changed: ${owner}`);
    const bodyStart = start + prefix.length - 1;
    const end = findMatchingDelimiter(source, bodyStart, open, close, owner);
    if ([...source.slice(bodyStart, end).matchAll(binding)].length !== count)
      throw new Error(`Bundled Goal continuation binding changed: ${owner}`);
  }
}

function processTargets(root, verify) {
  const plans = Object.entries(TARGETS).map(([kind, relative]) => {
    const file = path.join(root, relative);
    const source = fs.readFileSync(file, 'utf8');
    return { file, relative, source, next: transform(source, kind, relative) };
  });
  const supportFile = path.join(root, 'dist', 'native-support', SUPPORT);
  const states = [...plans.map(plan => plan.source === plan.next), fs.existsSync(supportFile)];
  if (states.some(Boolean) && states.some(value => !value))
    throw new Error('Mixed Goal continuation owners; rebuild the pristine runtime');
  if (verify && !states.every(Boolean)) throw new Error('Goal continuation owners are missing');
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) {
    if (!states.every(Boolean)) throw new Error('Bundled Goal continuation requires patched source owners');
    verifyBundle(fs.readFileSync(bundle, 'utf8'));
  }
  nativeSupportModule(root, SUPPORT, SUPPORT_SOURCE, verify);
  return plans.flatMap(plan => !verify && writeIfChanged(plan.file, plan.source, plan.next) ? [plan.relative] : []);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, verifyBundle, TARGETS },
};
