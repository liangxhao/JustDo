'use strict';

const fs = require('fs');
const path = require('path');
const {
  beginRuntimePatchPhase,
  endRuntimePatchPhase,
  readRuntimeTextFile,
} = require('../patches/v2026.12.10/_patch-utils.js');

const TARGET_VERSION = '2026.12.10';
const PROVIDER_TRANSPORT_BASENAME = 'openai-completions-transport-BZVRZ0bi.mjs';
const COMPLETIONS_PROVIDER_BASENAME = 'openai-completions-CCeFiIgj.mjs';

function walkJavaScriptFiles(dir, output = []) {
  if (!fs.existsSync(dir)) return output;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'control-ui') walkJavaScriptFiles(fullPath, output);
    } else if (entry.isFile() && /\.(?:cjs|mjs|js)$/.test(entry.name)) {
      output.push(fullPath);
    }
  }
  return output;
}

function findFileWithAll(files, fragments, label) {
  const matches = files.filter(filePath => {
    const content = readRuntimeTextFile(filePath);
    return fragments.every(fragment => content.includes(fragment));
  });
  if (matches.length === 0) {
    throw new Error(`Pristine OpenClaw contract is missing: ${label}`);
  }
  return matches.map(filePath => path.basename(filePath));
}

// The locked provider and managed transport share this producer. Resolve only
// its audited import graph; the shared index admits only explicit writable targets.
function resolveNativeProviderTransportArtifact(runtimeDir, options = {}) {
  const root = path.resolve(runtimeDir, 'node_modules', '@openclaw', 'ai');
  const packagePath = path.join(root, 'package.json');
  const runtimePackagePath = path.join(runtimeDir, 'package.json');
  const declared = fs.existsSync(runtimePackagePath)
    ? JSON.parse(fs.readFileSync(runtimePackagePath, 'utf8')).dependencies?.['@openclaw/ai']
    : undefined;
  if (declared !== undefined && declared !== TARGET_VERSION)
    throw new Error(`OpenClaw must pin @openclaw/ai@${TARGET_VERSION}`);
  if (!fs.existsSync(packagePath)) {
    if (options.required || declared !== undefined)
      throw new Error('Locked @openclaw/ai dependency is missing; rebuild pristine runtime.');
    return null;
  }
  const file = path.join(root, 'dist', PROVIDER_TRANSPORT_BASENAME);
  const transportsPath = path.join(root, 'dist', 'transports.mjs');
  const providersPath = path.join(root, 'dist', 'providers.mjs');
  const providerPath = path.join(root, 'dist', COMPLETIONS_PROVIDER_BASENAME);
  const proofFiles = [packagePath, transportsPath, providersPath, providerPath, file].sort();
  const runtimeRoot = fs.realpathSync(runtimeDir);
  for (const proofFile of proofFiles) {
    const relative = path.relative(runtimeRoot, fs.realpathSync(proofFile));
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
        !fs.statSync(proofFile).isFile())
      throw new Error('Locked @openclaw/ai provider transport escaped the runtime.');
  }
  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  if (pkg.name !== '@openclaw/ai' || pkg.version !== TARGET_VERSION)
    throw new Error(`Expected @openclaw/ai@${TARGET_VERSION}`);
  if (pkg.exports?.['./transports']?.import !== './dist/transports.mjs' ||
      pkg.exports?.['./providers']?.import !== './dist/providers.mjs')
    throw new Error('Locked @openclaw/ai provider or transport export changed.');
  const importsProducer = (sourcePath, binding) => {
    const source = fs.readFileSync(sourcePath, 'utf8');
    const imports = [...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/gu)]
      .filter(match => match[2] === `./${PROVIDER_TRANSPORT_BASENAME}`);
    return imports.length === 1 && imports[0][1].split(',').some(specifier => specifier.trim() === binding);
  };
  const providers = fs.readFileSync(providersPath, 'utf8');
  if (!importsProducer(transportsPath, 't as createOpenAICompletionsTransportStreamFn') ||
      !importsProducer(providerPath, 'n as streamOpenAICompletionsRequest') ||
      !providers.includes(`createLazyRegistration("openai-completions", () => import("./${COMPLETIONS_PROVIDER_BASENAME}")`) ||
      !fs.readFileSync(providerPath, 'utf8').includes('streamOpenAICompletionsRequest(model, context, options, "direct")'))
    throw new Error('Locked @openclaw/ai no longer imports the audited tool-call producer.');
  return { file, proofFiles };
}

// Check the installed producer before any integration source writes. Separate
// files cannot contribute disconnected keyword evidence for this contract.
function verifyNativeProviderTransportContracts(runtimeDir) {
  const artifact = resolveNativeProviderTransportArtifact(runtimeDir, { required: true });
  return findFileWithAll([artifact.file], [
    'function finalizeOpenAICompletionsToolCalls(',
    'options.allowSilentToolCallPromotion !== false',
    'block.text.trim().length > 0',
    'output.stopReason = "toolUse"',
    'output.stopReason = "error"',
    'Provider returned an incomplete or malformed tool call',
    'finalizeTerminalToolCallArguments(',
  ], 'OpenAI silent-only promotion and malformed tool-call rejection in @openclaw/ai');
}


const STOP_OWNERS = [
  ['sessions-abort-D-NZMzHs.mjs', '"sessions.abort":', '...!f?{cascadeDescendants:true}:{}',
    'clearQueued===true', 'await retireSessionMcpRuntime('],
  ['session-controller.stop-DJFOw5cU.mjs', 'function stopSession(e)',
    'SESSION_STOP_POLICY[e.source]', 'n.cancelQueued?t.selectPendingInputs():[]',
    'n.stopChildren?e.stopChildren?.(applyParentStop)'],
  ['cancel-descendants-DGKU1yKf.mjs', 'async function abortControlledSubagents(e)',
    'e.beforeKill', 'failed:'],
  ['subagent-control-kill-CNk9dPeW.mjs', 'await e.beforeKill(t.sealRootSelection)',
    'await t.refresh()', 'e.tree.canTraverse()', 'killSubagentRunTree('],
  ['chat-abort-CZlLsRDW.mjs',
    'releaseAgentRunDelegatedAuthority(i.adapter.agentRunDelegatedAuthority)',
    'requestRpcSourceCancellation(i,createChatAbortSignalReason(r,t.diagnosticReason),t.assertCurrent)',
    'e.broadcast(`chat`,u,', 'if(!t.preserveTerminal&&isRpcSourceRegistered(i)'],
  ['chat-abort-ops-DdRRuMGO.mjs', 'function createChatAbortOps(e)',
    'e.cancelRunBoundApprovals?.(t).catch('],
  ['server-aux-handlers-DWSmq5xS.mjs', 'function cancelAgentRuntimeBoundApprovals(e)',
    'function cancelUnboundRunApprovals(', 'e.manager.forceDenyDetailed(t.id,`run-aborted`,'],
];

const RESTART_OWNERS = [
  ['session-lifecycle-projection-ctO83qDr.mjs', 'function deriveGatewaySessionLifecycleSnapshot(',
    'deriveSessionLifecycleSnapshot({...e,'],
  ['session-restart-resume-DS-OizrV.mjs', 'async function continueSessionQueuedInputs(',
    'captureSessionQueuedInputsForRestart(', 'racePromiseWithAbortSignal(',
    'runWithGatewayIndependentRootWorkAdmission(', 'sessionKey:t.sessionKey,sessionId:t.sessionId,idempotencyKey:r.run_id',
    '`restart-unrecoverable`', 'function resolveStartupRestartMarker(',
    '!hasAgentRunContextExecutionOwner(', 'captureSessionEventTargetForHost(',
    'if(o.sessionId!==u.sessionId)throw new Error(`Session changed before restart resume admission`)', 'source:`restart`,sourceRunId:h.sourceRunId,expectedTarget:o'],
];

const UPSTREAM_OWNERS = {
  'live-thinking-stream': [
    ['embedded-agent-subscribe-D-UjNTCF.mjs', 'i===`thinking_start`||i===`thinking_delta`',
      'openReasoningStream(e)', 'const emitReasoningStream='],
  ],
  'history-display-projection': [
    ['chat-display-projection.sanitize-DAOZDF0v.mjs',
      'for(const e of[`thinkingSignature`,`openclawReasoningReplay`])if(e in n){delete n[e]'],
    ['chat-message-content-DFcpM6sm.mjs', 't?.type===`redacted_thinking`'],
    ['replay-history-Cq9TJxtb.mjs', 'new Set([`attachment`,`attachment_error`,`audio`,`image`,`video`])',
      'MANAGED_DISPLAY_BLOCK_TYPES.has('],
    ['attempt-transcript-helpers-R6FUGqA_.mjs', 'from"./replay-history-Cq9TJxtb.mjs"',
      'stripToolResultDetails(normalizeAssistantReplayContent('],
  ],
  'native-tool-directory': [
    ['tool-search-BbvKb0Cy.mjs', 'function applyToolSchemaDirectoryCatalog(e)',
      'resolveToolSearchConfig(e.config)'],
    ['tool-surface-runtime-CQQhBlfl.mjs', 'createToolSearchTools', 'toolSearchCatalogRef:l',
      'clearToolSearchCatalog({catalogRef:l})'],
  ],
  'native-session-goals': [
    ['inbound-meta-CNJHLW0z.mjs', 'ACTIVE_GOAL_CONTEXT_PREFIX', 'Active goal: '],
    ['openclaw-tools-RKMPLDJn.mjs', 'create_goal', 'update_goal', 'get_goal'],
    ['sessions-goal-CLSEAkvw.mjs', 'validateSessionsGoalUpdateParams',
      'validateSessionsGoalClearParams', 'handleSessionGoalMutation'],
    ['session-create-root-Ce-pQ8Nm.mjs', 'action:`start`,operationId:s.idempotencyKey',
      'issuedAtMs:s.intent.issuedAtMs,objective:s.message'],
  ],
  'native-decision-tool': [
    ['openclaw-tools-RKMPLDJn.mjs', 'decision_evaluate', 'function createDecisionTool('],
  ],
  'subagent-queue-and-wait': [
    ['subagent-spawn-BIk79FDS.mjs', 'lane:AGENT_LANE_SUBAGENT',
      'status:`accepted`,childSessionKey:', 'swarmCollector'],
    ['agents-wait-tool-B7ODeLMX.mjs', 'agents_wait', 'completed', 'pending'],
    ['session-followup-completion-8MXwvTM2.mjs', 'requesterSessionKey',
      'captureSessionTarget({storeScope:', 'incarnation:a.entry.sessionId', 'requesterSettleWake'],
  ],
  'persistent-approval-lifecycle': [
    ['code-mode-state-BvP5-f1j.mjs', 'function observeAgentRunApprovalWait(', 'pausedMs'],
    ['bash-tools-Dhdbtkie.mjs', 'resolveExecApprovalWaitOutcome', 'resolveTimedOut', 'approvalId'],
  ],
  'native-approval-timeouts': [
    ['exec-approvals-core-TIP1_5L3.mjs', 'DEFAULT_EXEC_APPROVAL_TIMEOUT_MS=18e5'],
    ['plugin-approvals-C7G0F_Lt.mjs', 'DEFAULT_PLUGIN_APPROVAL_TIMEOUT_MS=12e4',
      'MAX_PLUGIN_APPROVAL_TIMEOUT_MS=6e5', 'Math.min(MAX_PLUGIN_APPROVAL_TIMEOUT_MS,Math.max(1,Math.floor('],
  ],
  'compaction-and-context-budget': [
    ['preemptive-compaction-qC-9DgwG.mjs', 'shouldPreemptivelyCompactBeforePrompt',
      'buildPrePromptContextBudgetStatus'],
    ['request-budget-DkrCAv_x.mjs', 'async function runCheckpointCompaction(', 'readPreviousCheckpoint(n.previousSummary)',
      'validateCheckpoint(n.text,f,m)', 'summary:renderCheckpointSummary('],
  ],
  'native-peer-writer-scope': [
    ['in-process-gateway-B3v9cRH_.mjs', 'AsyncLocalStorage.snapshot()',
      'bindSessionSendDeliveryContext(()=>callAgentToolGatewayRequestBound('],
    ['server-plugin-in-process-dispatch-C3pGF279.mjs',
      'runWithoutOwnedSessionTranscriptWrites(()=>runOutsideOperatorToolGatewayAuthority(',
      'withoutGatewayToolCallerIdentity('],
    ['transcript-write-context-store-bmRa65AY.mjs',
      'function runWithoutOwnedSessionTranscriptWrites(e){return ownedTranscriptWriteContext.exit(e)}'],
  ],
  'canonical-readiness-path-identity': [
    ['sqlite-worker-identity-kzL74rET.mjs', 'function resolveDatabasePathKey(',
      'path.join(realpathSync.native(', '=missingAncestorParent('],
    ['openclaw-agent-db-validation-cache-BmbMJNCp.mjs', 'function canonicalValidationReceipt(',
      'findOpenClawAgentDatabaseIdentity(e)?.canonicalPath', 'validatedPaths.set('],
  ],
  'openai-visible-stop-tool-safety': [
    ['attempt-BZi8em0O.mjs', 'installStreamWrapper(wrapStreamFnSanitizeMalformedToolCalls,',
      'wrapStreamFnPromoteStandaloneTextToolCalls(', 'wrapStreamFnHandleSensitiveStopReason('],
  ],
};

function verifyOwners(runtimeDir, owners, label) {
  return owners.map(([file, ...fragments]) => {
    const source = readRuntimeTextFile(path.resolve(runtimeDir, 'dist', file));
    if (fragments.some(fragment => !source.includes(fragment))) {
      throw new Error('Pristine OpenClaw contract changed: ' + label + ' in ' + file);
    }
    return file;
  });
}

function verifyNativeSessionStopContracts(runtimeDir) {
  return verifyOwners(runtimeDir, STOP_OWNERS, 'native session Stop');
}

function verifyNativeMainSessionRestartRecoveryContracts(runtimeDir) {
  const owners = verifyOwners(runtimeDir, RESTART_OWNERS, 'native restart recovery');
  for (const file of owners) {
    const source = readRuntimeTextFile(path.resolve(runtimeDir, 'dist', file));
    if (/RUNTIME_APP_STARTUP_(?:MAIN|ORPHAN)_RECOVERY_BOUNDARY|JUSTDO_APP_STARTED_AT_MS|isJustDoPriorAppMainSession/.test(source)) {
      throw new Error('Native main-session restart recovery contains the retired application-host boundary');
    }
  }
  return owners;
}

function listPatchFiles(repoRoot) {
  const patchDir = path.join(repoRoot, 'scripts', 'patches', `v${TARGET_VERSION}`);
  return fs
    .readdirSync(patchDir)
    .filter(name => /^\d.*\.cjs$/.test(name))
    .sort()
    .map(name => path.join(patchDir, name));
}

function verifyRetainedGaps(runtimeDir, patchFiles) {
  const gaps = [];
  for (const patchFile of patchFiles) {
    const patchModule = require(patchFile);
    if (typeof patchModule.verifyPatch !== 'function') {
      throw new Error(`${patchFile}: retained capability has no verifyPatch contract`);
    }
    let failedAsExpected = false;
    try {
      patchModule.verifyPatch(runtimeDir);
    } catch {
      failedAsExpected = true;
    }
    if (!failedAsExpected) {
      throw new Error(
        `${path.basename(patchFile)} already verifies on the pristine npm artifact; ` +
          'remove the redundant patch or repair its capability contract.',
      );
    }
    gaps.push(path.basename(patchFile));
  }
  return gaps;
}

function verifyPristineOpenClawContracts(runtimeDir, options = {}) {
  const packagePath = path.join(runtimeDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  if (pkg.name !== 'openclaw' || pkg.version !== TARGET_VERSION) {
    throw new Error(
      `Pristine contract audit expected openclaw@${TARGET_VERSION}, received ` +
        `${String(pkg.name)}@${String(pkg.version)}`,
    );
  }
  if (pkg.dependencies?.['@openclaw/ai'] !== TARGET_VERSION)
    throw new Error(`Pristine OpenClaw must pin @openclaw/ai@${TARGET_VERSION}`);
  for (const forbidden of ['runtime-patch-manifest.json', 'runtime-build-info.json']) {
    if (fs.existsSync(path.join(runtimeDir, forbidden))) {
      throw new Error(`Pristine contract audit rejected prebuilt artifact containing ${forbidden}`);
    }
  }

  const files = walkJavaScriptFiles(path.join(runtimeDir, 'dist'));
  if (files.length === 0) throw new Error('Pristine OpenClaw dist JavaScript is missing');

  const snapshot = new Map(files.map(filePath => [filePath, fs.readFileSync(filePath)]));
  beginRuntimePatchPhase(runtimeDir, snapshot);
  try {
    const upstream = Object.fromEntries(
      Object.entries(UPSTREAM_OWNERS).map(([label, owners]) => [label, verifyOwners(runtimeDir, owners, label)]),
    );
    upstream['native-session-stop'] = verifyNativeSessionStopContracts(runtimeDir);
    upstream['native-main-session-restart-recovery'] = verifyNativeMainSessionRestartRecoveryContracts(runtimeDir);

    const repoRoot = options.repoRoot ?? path.resolve(__dirname, '../..');
    const patchFiles = options.patchFiles ?? listPatchFiles(repoRoot);
    const retainedGaps = verifyRetainedGaps(runtimeDir, patchFiles);
    return { version: TARGET_VERSION, upstream, retainedGaps };
  } finally {
    endRuntimePatchPhase(runtimeDir);
  }
}

module.exports = {
  verifyPristineOpenClawContracts,
  verifyNativeSessionStopContracts,
  verifyNativeMainSessionRestartRecoveryContracts,
  verifyNativeProviderTransportContracts,
  resolveNativeProviderTransportArtifact,
};

if (require.main === module) {
  const runtimeDir = process.argv[2];
  if (!runtimeDir) {
    throw new Error('Usage: node scripts/openclaw/verify-openclaw-pristine-contracts.cjs <runtime-dir>');
  }
  const result = verifyPristineOpenClawContracts(path.resolve(runtimeDir));
  console.log(
    `[verify-openclaw-pristine-contracts] ${result.version}: ` +
      `${Object.keys(result.upstream).length} upstream contracts, ` +
      `${result.retainedGaps.length} retained gaps verified`,
  );
}
