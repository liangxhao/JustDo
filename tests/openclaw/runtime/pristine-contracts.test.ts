import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

const { verifyPristineOpenClawContracts, verifyNativeSessionStopContracts, verifyNativeMainSessionRestartRecoveryContracts,
  verifyNativeProviderTransportContracts, resolveNativeProviderTransportArtifact } =
  require('../../../scripts/openclaw/verify-openclaw-pristine-contracts.cjs') as {
    verifyNativeSessionStopContracts: (runtimeDir: string) => string[];
    verifyNativeMainSessionRestartRecoveryContracts: (runtimeDir: string) => string[];
    verifyNativeProviderTransportContracts: (runtimeDir: string) => string[];
    resolveNativeProviderTransportArtifact: (
      runtimeDir: string,
      options?: { required?: boolean },
    ) => { file: string; proofFiles: string[] } | null;
    verifyPristineOpenClawContracts: (
      runtimeDir: string,
      options: { patchFiles: string[] },
    ) => {
      version: string;
      upstream: Record<string, string[]>;
      retainedGaps: string[];
    };
  };

const temporaryRoots: string[] = [];
const PROVIDER_TRANSPORT_BASENAME = 'openai-completions-transport-DTnyHx7f.mjs';
const COMPLETIONS_PROVIDER_BASENAME = 'openai-completions-qxiaHEl8.mjs';

function createProviderTransportFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-contract-'));
  temporaryRoots.push(root);
  const ai = path.join(root, 'node_modules', '@openclaw', 'ai');
  fs.mkdirSync(path.join(ai, 'dist'), { recursive: true });
  const metadata = {
    name: '@openclaw/ai', version: '2026.12.6',
    exports: {
      './transports': { import: './dist/transports.mjs' },
      './providers': { import: './dist/providers.mjs' },
    },
  };
  const packagePath = path.join(ai, 'package.json');
  const sourcePath = path.join(ai, 'dist', PROVIDER_TRANSPORT_BASENAME);
  const source = `function finalizeOpenAICompletionsToolCalls(output, candidate, options) {
    if (options.allowSilentToolCallPromotion !== false && block.text.trim().length > 0) output.stopReason = "toolUse";
    else { output.stopReason = "error"; throw Error("Provider returned an incomplete or malformed tool call"); }
    finalizeTerminalToolCallArguments(output);
  }`;
  fs.writeFileSync(packagePath, JSON.stringify(metadata));
  fs.writeFileSync(sourcePath, source);
  fs.writeFileSync(path.join(ai, 'dist', 'transports.mjs'),
    `import { t as createOpenAICompletionsTransportStreamFn } from "./${PROVIDER_TRANSPORT_BASENAME}";`);
  fs.writeFileSync(path.join(ai, 'dist', 'providers.mjs'),
    `createLazyRegistration("openai-completions", () => import("./${COMPLETIONS_PROVIDER_BASENAME}").then((n) => n.t));`);
  fs.writeFileSync(path.join(ai, 'dist', COMPLETIONS_PROVIDER_BASENAME),
    `import { n as streamOpenAICompletionsRequest } from "./${PROVIDER_TRANSPORT_BASENAME}";\n` +
    'const streamOpenAICompletions = (model, context, options) => streamOpenAICompletionsRequest(model, context, options, "direct");');
  return { root, ai, metadata, packagePath, sourcePath, source };
}

const EXPECTED_PATCH_FILES = [
  '001-managed-pip-config-environment.cjs',
  '002-final-system-prompt-replacements.cjs',
  '003-agent-request-metadata.cjs',
  '008-trusted-local-file-media.cjs',
  '009-offline-official-plugin-catalog.cjs',
  '010-disable-configured-plugin-auto-install.cjs',
  '011-reset-display-history.cjs',
  '012-managed-session-fork-target-key.cjs',
  '013-mxc-external-skill-paths.cjs',
  '015-admin-session-cwd.cjs',
  '016-cron-session-permission.cjs',
  '019-plugin-owned-execution.cjs',
  '020-shared-terminal-launch.cjs',
  '022-native-compaction-lifecycle.cjs',
  '023-computer-overlay-activity.cjs',
  '024-windows-plugin-recovery-junctions.cjs',
  '025-nonblocking-sqlite-retirement.cjs',
  '026-scoped-finalize-hook-admission.cjs',
  '028-reasoning-completions-streaming.cjs',
  '029-tool-call-format-recovery.cjs',
  '030-mcp-app-session-workspace.cjs',
  '031-goal-continuation-admission.cjs',
  '032-run-progress-observations.cjs',
  '033-windows-plugin-directory-publication.cjs',
  '034-commentary-block-ownership.cjs',
  '036-acp-completion-lineage.cjs',
  '037-project-skill-precedence.cjs',
  '038-subagent-model-inventory.cjs',
  '040-plugin-recovery-missing-source.cjs',
  '041-mcp-app-view-keepalive.cjs',
  '049-manual-skill-status-refresh.cjs',
  '050-harness-workspace-file-access.cjs',
  '053-model-transport-bridge.cjs',
  '054-browser-web-fetch-route.cjs',
] as const;

const UPSTREAM_CONTRACTS = [
  "live-thinking-stream",
  "history-display-projection",
  "native-tool-directory",
  "native-session-goals",
  "native-decision-tool",
  "subagent-queue-and-wait",
  "persistent-approval-lifecycle",
  "native-approval-timeouts",
  "compaction-and-context-budget",
  "native-peer-writer-scope",
  "canonical-readiness-path-identity",
  "openai-visible-stop-tool-safety",
  "native-session-stop",
  "native-main-session-restart-recovery"
];
const NATIVE_STOP_FILES = [
  "sessions-abort-DCsZT3tI.mjs",
  "session-controller.stop-DRUqi0C8.mjs",
  "cancel-descendants-3FFYWaUD.mjs",
  "subagent-control-kill-lf4d5t1U.mjs",
  "chat-abort-Bbq4kmrp.mjs",
  "chat-abort-ops-DdRRuMGO.mjs",
  "server-aux-handlers-CeWS3nQY.mjs"
];
const NATIVE_RECOVERY_FILES = [
  "session-lifecycle-projection-BRsrDQNe.mjs",
  "session-restart-resume-D1ZKaANO.mjs"
];
const EXACT_OWNER_FIXTURES = {
  "embedded-agent-subscribe-B9i2WbO8.mjs": "i===`thinking_start`||i===`thinking_delta`\nopenReasoningStream(e)\nconst emitReasoningStream=",
  "chat-display-projection.sanitize-Cy5-A9W0.mjs": "for(const e of[`thinkingSignature`,`openclawReasoningReplay`])if(e in n){delete n[e]",
  "chat-message-content-BwODI7B3.mjs": "t?.type===`redacted_thinking`",
  "replay-history-ChjzBV1I.mjs": "new Set([`attachment`,`attachment_error`,`audio`,`image`,`video`])\nMANAGED_DISPLAY_BLOCK_TYPES.has(",
  "attempt-transcript-helpers-BiWXK6jz.mjs": 'from"./replay-history-ChjzBV1I.mjs"\nstripToolResultDetails(normalizeAssistantReplayContent(',
  "tool-search-DU_KR4yQ.mjs": "function applyToolSchemaDirectoryCatalog(e)\nresolveToolSearchConfig(e.config)",
  "tool-surface-bridge-CuHlMZ2Q.mjs": "createToolSearchTools\ntoolSearchCatalogRef:u\nclearToolSearchCatalog({catalogRef:u})",
  "inbound-meta-xPs_sZfl.mjs": "ACTIVE_GOAL_CONTEXT_PREFIX\nActive goal: ",
  "openclaw-tools-CRE-C_AA.mjs": "create_goal\nupdate_goal\nget_goal\ndecision_evaluate\nfunction createDecisionTool(",
  "sessions-goal-B7Me2L4H.mjs": "validateSessionsGoalUpdateParams\nvalidateSessionsGoalClearParams\nhandleSessionGoalMutation",
  "session-create-root-CIJMdFHK.mjs": "action:`start`,operationId:s.idempotencyKey\nissuedAtMs:s.intent.issuedAtMs,objective:s.message",
  "subagent-spawn-BLnEx5-u.mjs": "lane:AGENT_LANE_SUBAGENT\nstatus:`accepted`,childSessionKey:\nswarmCollector",
  "agents-wait-tool-DS1WQsUi.mjs": "agents_wait\ncompleted\npending",
  "session-followup-completion-B7c5wMnf.mjs": "requesterSessionKey\ncaptureSessionTarget({storeScope:\nincarnation:a.entry.sessionId\nrequesterSettleWake",
  "code-mode-state-DgYklGO1.mjs": "function observeAgentRunApprovalWait(\npausedMs",
  "bash-tools-CXO8w-Bu.mjs": "resolveExecApprovalWaitOutcome\nresolveTimedOut\napprovalId",
  "exec-approvals-core-TIP1_5L3.mjs": "DEFAULT_EXEC_APPROVAL_TIMEOUT_MS=18e5",
  "plugin-approvals-i_02dc8L.mjs": "DEFAULT_PLUGIN_APPROVAL_TIMEOUT_MS=12e4\nMAX_PLUGIN_APPROVAL_TIMEOUT_MS=6e5\nMath.min(MAX_PLUGIN_APPROVAL_TIMEOUT_MS,Math.max(1,Math.floor(",
  "preemptive-compaction-vIjFAcUD.mjs": "shouldPreemptivelyCompactBeforePrompt\nbuildPrePromptContextBudgetStatus",
  "tool-schema-quarantine-DH4Q0jr7.mjs": "summarizeCompactionHistory\npreviousSummary\nreconcileRequestSelection(s)\nbuildStructuredFallbackSummary(",
  "in-process-gateway-OSlbkdnX.mjs": "AsyncLocalStorage.snapshot()\nbindSessionSendDeliveryContext(()=>callAgentToolGatewayRequestBound(",
  "server-plugin-in-process-dispatch-Hj2f8QUt.mjs": "runWithoutOwnedSessionTranscriptWrites(()=>runOutsideOperatorToolGatewayAuthority(\nwithoutGatewayToolCallerIdentity(",
  "transcript-write-context-store-bmRa65AY.mjs": "function runWithoutOwnedSessionTranscriptWrites(e){return ownedTranscriptWriteContext.exit(e)}",
  "sqlite-worker-identity-D1VOcLyg.mjs": "function resolveDatabasePathKey(\npath.join(realpathSync.native(\n=missingAncestorParent(",
  "openclaw-agent-db-validation-cache-JfV5e7b9.mjs": "function canonicalValidationReceipt(\nfindOpenClawAgentDatabaseIdentity(e)?.canonicalPath\nvalidatedPaths.set(",
  "attempt-SHPSUEs_.mjs": "installStreamWrapper(wrapStreamFnSanitizeMalformedToolCalls,\nwrapStreamFnPromoteStandaloneTextToolCalls(\nwrapStreamFnHandleSensitiveStopReason(",
  "sessions-abort-DCsZT3tI.mjs": "\"sessions.abort\":\n...!f?{cascadeDescendants:true}:{}\nclearQueued===true\nawait retireSessionMcpRuntime(",
  "session-controller.stop-DRUqi0C8.mjs": "function stopSession(e)\nSESSION_STOP_POLICY[e.source]\nn.cancelQueued?t.selectPendingInputs():[]\nn.stopChildren?e.stopChildren?.(applyParentStop)",
  "cancel-descendants-3FFYWaUD.mjs": "async function abortControlledSubagents(e)\ne.beforeKill\nfailed:",
  "subagent-control-kill-lf4d5t1U.mjs": "await e.beforeKill(t.sealRootSelection)\nawait t.refresh()\ne.tree.canTraverse()\nkillSubagentRunTree(",
  "chat-abort-Bbq4kmrp.mjs": "releaseAgentRunDelegatedAuthority(i.adapter.agentRunDelegatedAuthority)\nrequestRpcSourceCancellation(i,createChatAbortSignalReason(r,t.diagnosticReason),t.assertCurrent)\ne.broadcast(`chat`,u,\nif(!t.preserveTerminal&&isRpcSourceRegistered(i)",
  "chat-abort-ops-DdRRuMGO.mjs": "function createChatAbortOps(e)\ne.cancelRunBoundApprovals?.(t).catch(",
  "server-aux-handlers-CeWS3nQY.mjs": "function cancelAgentRuntimeBoundApprovals(e)\nfunction cancelUnboundRunApprovals(\ne.manager.forceDenyDetailed(t.id,`run-aborted`,",
  "session-lifecycle-projection-BRsrDQNe.mjs": "function deriveGatewaySessionLifecycleSnapshot(\nderiveSessionLifecycleSnapshot({...e,",
  "session-restart-resume-D1ZKaANO.mjs": "async function continueSessionQueuedInputs(\ncaptureSessionQueuedInputsForRestart(\nracePromiseWithAbortSignal(\nrunWithGatewayIndependentRootWorkAdmission(\nsessionKey:t.sessionKey,sessionId:t.sessionId,idempotencyKey:r.run_id\n`restart-unrecoverable`\nfunction resolveStartupRestartMarker(\n!hasAgentRunContextExecutionOwner(\ncaptureSessionEventTargetForHost(\nif(o.sessionId!==u.sessionId)throw new Error(`Session changed before restart resume admission`)\nsource:`restart`,sourceRunId:h.sourceRunId,expectedTarget:o"
};

function writeDistFile(root: string, name: string, content: string) {
  fs.writeFileSync(path.join(root, 'dist', name), content);
}

function createPristineFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pristine-contract-'));
  temporaryRoots.push(root);
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root,'package.json'),
    JSON.stringify({ name: 'openclaw', version: '2026.12.6', dependencies: { '@openclaw/ai': '2026.12.6' } }),
  );
  for (const [file, content] of Object.entries(EXACT_OWNER_FIXTURES)) writeDistFile(root, file, content);
  return root;
}

function writePatch(root: string, verifies: boolean): string {
  const patchPath = path.join(root, verifies ? 'redundant.cjs' : 'required.cjs');
  fs.writeFileSync(
    patchPath,
    verifies
      ? 'module.exports.verifyPatch = () => true;'
      : "module.exports.verifyPatch = () => { throw new Error('pristine gap'); };",
  );
  return patchPath;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('OpenClaw pristine artifact contracts', () => {
  test('requires connected native recovery evidence and rejects the retired host boundary', () => {
    const root = createPristineFixture();
    expect(verifyNativeMainSessionRestartRecoveryContracts(root)).toEqual(NATIVE_RECOVERY_FILES);
    const file = path.join(root, 'dist/session-restart-resume-D1ZKaANO.mjs');
    const original = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, original.replace('captureSessionQueuedInputsForRestart(', ''));
    writeDistFile(root, 'disconnected-resume.js', 'captureSessionQueuedInputsForRestart(');
    expect(() => verifyNativeMainSessionRestartRecoveryContracts(root)).toThrow('native restart recovery');
    fs.writeFileSync(file, original.replace('Session changed before restart resume admission', ''));
    expect(() => verifyNativeMainSessionRestartRecoveryContracts(root)).toThrow('native restart recovery');
    fs.writeFileSync(file, original + '\n// RUNTIME_APP_STARTUP_MAIN_RECOVERY_BOUNDARY_V2026_10_7');
    expect(() => verifyNativeMainSessionRestartRecoveryContracts(root)).toThrow('retired application-host boundary');
  });

  test('binds the separately installed provider transport to its exact identity and connected source', () => {
    const { root, ai, metadata, packagePath, sourcePath, source } = createProviderTransportFixture();
    expect(verifyNativeProviderTransportContracts(root)).toEqual([PROVIDER_TRANSPORT_BASENAME]);
    const artifact = resolveNativeProviderTransportArtifact(root, { required: true });
    expect(artifact).toEqual({
      file: sourcePath,
      proofFiles: [packagePath, sourcePath, ...['transports.mjs', 'providers.mjs', COMPLETIONS_PROVIDER_BASENAME]
        .map(name => path.join(ai, 'dist', name))].sort(),
    });
    const { runtimeJavaScriptFiles } = require('../../../scripts/patches/v2026.12.6/_patch-utils.js');
    expect(runtimeJavaScriptFiles(root)).toEqual([sourcePath]);
    fs.writeFileSync(packagePath, JSON.stringify({ ...metadata, version: '2026.9.8' }));
    expect(() => verifyNativeProviderTransportContracts(root)).toThrow('Expected @openclaw/ai@2026.12.6');
    fs.writeFileSync(packagePath, JSON.stringify(metadata));
    fs.writeFileSync(sourcePath, source.replace('finalizeTerminalToolCallArguments(output);', ''));
    fs.writeFileSync(path.join(ai, 'dist/unrelated.mjs'), 'finalizeTerminalToolCallArguments(output);');
    expect(() => verifyNativeProviderTransportContracts(root)).toThrow('malformed tool-call rejection');
  });

  test.each(['transport export', 'provider export', 'managed import', 'provider import', 'lazy provider', 'direct call'])(
    'rejects a changed provider transport graph at %s',
    change => {
      const { root, ai, metadata, packagePath } = createProviderTransportFixture();
      if (change === 'transport export') metadata.exports['./transports'].import = './dist/unrelated.mjs';
      if (change === 'provider export') metadata.exports['./providers'].import = './dist/unrelated.mjs';
      fs.writeFileSync(packagePath, JSON.stringify(metadata));
      const file = path.join(ai, 'dist', change === 'managed import' ? 'transports.mjs' :
        change === 'lazy provider' ? 'providers.mjs' : COMPLETIONS_PROVIDER_BASENAME);
      if (change === 'managed import' || change === 'provider import' || change === 'lazy provider')
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('openai-completions-', 'unrelated-'));
      if (change === 'direct call')
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('options, "direct"', 'options, "managed"'));
      expect(() => resolveNativeProviderTransportArtifact(root)).toThrow(/changed|audited tool-call producer/u);
    },
  );

  test('permits dependency-free fixtures but fails closed for required or declared AI dependencies', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-contract-'));
    temporaryRoots.push(root);
    expect(resolveNativeProviderTransportArtifact(root)).toBeNull();
    expect(() => resolveNativeProviderTransportArtifact(root, { required: true })).toThrow('missing');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@openclaw/ai': '2026.12.6' } }));
    expect(() => resolveNativeProviderTransportArtifact(root)).toThrow('missing');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@openclaw/ai': '2026.9.8' } }));
    expect(() => resolveNativeProviderTransportArtifact(root)).toThrow('must pin');
  });

  test('rejects a provider transport graph whose physical files escape the runtime', () => {
    const { root, ai } = createProviderTransportFixture();
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-contract-external-'));
    temporaryRoots.push(external);
    fs.cpSync(path.join(ai, 'dist'), path.join(external, 'dist'), { recursive: true });
    fs.rmSync(path.join(ai, 'dist'), { recursive: true });
    fs.symlinkSync(path.join(external, 'dist'), path.join(ai, 'dist'), 'junction');
    expect(() => resolveNativeProviderTransportArtifact(root)).toThrow('escaped the runtime');
  });
  test.each(NATIVE_STOP_FILES)(
    'rejects an artifact missing native Stop capability in %s',
    name => {
      const root = createPristineFixture();
      fs.unlinkSync(path.join(root, 'dist', name));

      expect(() => verifyPristineOpenClawContracts(root, { patchFiles: [] })).toThrow(
        /ENOENT/,
      );
    },
  );

  test('does not combine disconnected native Stop wiring into evidence', () => {
    const root = createPristineFixture();
    writeDistFile(root, 'chat-abort-ops-DdRRuMGO.mjs', 'function createChatAbortOps() {}');
    writeDistFile(root, 'unrelated-stop.js', 'context.cancelRunBoundApprovals?.(runId).catch');

    expect(() => verifyNativeSessionStopContracts(root)).toThrow(
      /native session Stop/,
    );
  });

  test('keeps the independently auditable v2026.12.6 patch inventory exact', () => {
    const patchDir = path.resolve('scripts', 'patches', 'v2026.12.6');
    const patchFiles = fs
      .readdirSync(patchDir)
      .filter(name => /^\d.*\.cjs$/.test(name))
      .sort();

    expect(patchFiles).toEqual(EXPECTED_PATCH_FILES);
    const evidence = JSON.parse(fs.readFileSync(path.join(patchDir, 'pristine-targets.json'), 'utf8')) as {
      targets: Array<{ file: string; sha256: string }>;
    };
    for (const { file, sha256 } of evidence.targets) expect(sha256, file).toMatch(/^[\da-f]{64}$/u);
    const lineBudgets: Record<string, number> = {
      // Fork admission audits schema, handler forwarding and native/worker
      // projections together, including rejection of partially applied fields.
      '012-managed-session-fork-target-key.cjs': 625,
      // Async native preparation and the current-owner/settled-publication
      // atomic groups remain in this capability; their bodies have separate
      // full-function semantic guards. Keep the wiring's budget narrow.
      '019-plugin-owned-execution.cjs': 1400,
      // The same recovery capability also binds the native accepted nested
      // receipt and terminal-dispatch owners; projection stays in Runtime Services.
      '029-tool-call-format-recovery.cjs': 1850,
      // Also carry native reply-exhaustion evidence to the Goal transaction
      // through the two execution paths and verify the bindings in the bundle.
      '031-goal-continuation-admission.cjs': 905,
    };
    for (const name of patchFiles) {
      const content = fs.readFileSync(path.join(patchDir, name), 'utf8');
      const head = content.split(/\r?\n/u).slice(0, 16).join('\n');
      for (const label of ['Capability', 'Target', 'Scope', 'Safety', 'Remove when']) {
        expect(head, `${name} is missing ${label}`).toContain(`// ${label}:`);
      }
      // Owned execution audits multiple registry, dispatch and tool lifetime
      // seams together; keep its explicit budget bounded without relaxing others.
      const lineBudget = lineBudgets[name] ?? 600;
      expect(content.split(/\r?\n/u).length, `${name} exceeds its audited line budget`).toBeLessThan(lineBudget);
    }
  });

  test('records upstream replacements and requires retained patches to fail pristine verification', () => {
    const root = createPristineFixture();
    const result = verifyPristineOpenClawContracts(root, {
      patchFiles: [writePatch(root, false)],
    });

    expect(result.version).toBe('2026.12.6');
    expect(Object.keys(result.upstream)).toEqual(UPSTREAM_CONTRACTS);
    expect(result.retainedGaps).toEqual(['required.cjs']);
  });


  test('rejects a redundant patch or a previously patched runtime', () => {
    const root = createPristineFixture();
    expect(() =>
      verifyPristineOpenClawContracts(root, { patchFiles: [writePatch(root, true)] }),
    ).toThrow(/already verifies on the pristine npm artifact/);

    fs.writeFileSync(path.join(root, 'runtime-patch-manifest.json'), '{}');
    expect(() =>
      verifyPristineOpenClawContracts(root, { patchFiles: [writePatch(root, false)] }),
    ).toThrow(/rejected prebuilt artifact/);
  });

  test('rejects keyword-only evidence split across unrelated files', () => {
    const root = createPristineFixture();
    const thinkingPath = path.join(root, 'dist', 'embedded-agent-subscribe-B9i2WbO8.mjs');
    const thinking = fs.readFileSync(thinkingPath, 'utf8');
    fs.writeFileSync(thinkingPath, thinking.replace('openReasoningStream(e)', ''));
    writeDistFile(root, 'unrelated.js', 'openReasoningStream(e)');

    expect(() =>
      verifyPristineOpenClawContracts(root, { patchFiles: [writePatch(root, false)] }),
    ).toThrow(/live-thinking-stream/);
  });
});
