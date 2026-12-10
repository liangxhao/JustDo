import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { resolveSlashInput, SlashCommandExecution } from '@shared/cowork/slashCommands';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';

import { submitCoworkMessage } from '@/features/cowork/components/composer/submission/coworkMessageSubmit';
import { createSessionSubmission } from '@/features/cowork/components/composer/submission/sessionSubmission';
import { i18nService } from '@/services/i18n';

// Exercise the production Composer send handler and error presentation without mounting the whole view.
const source = ts.createSourceFile(
  'CoworkView.tsx',
  readFileSync(path.resolve(__dirname, '../CoworkView.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const failureCallbacks: ts.Expression[] = [];
let sendHandler: ts.Expression | undefined;
function collectFailureCallbacks(node: ts.Node): void {
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'submitCoworkMessage')
    failureCallbacks.push(node.arguments[1]);
  ts.forEachChild(node, collectFailureCallbacks);
}
function findSendHandler(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'handleSendMessage' && node.initializer) {
    sendHandler = node.initializer;
    collectFailureCallbacks(sendHandler);
    return;
  }
  ts.forEachChild(node, findSendHandler);
}
findSendHandler(source);
if (!sendHandler || failureCallbacks.length !== 1)
  throw new Error(`Expected one session send failure callback, found ${failureCallbacks.length}.`);
const transpileExpression = (expression: ts.Expression) => ts.transpileModule(`(${expression.getText(source)})`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const callbackScript = transpileExpression(failureCallbacks[0]);
const sendHandlerScript = transpileExpression(sendHandler);

test.each([
  { language: 'zh' as const, error: 'fixturePluginAdmissionFailed', unknown: false, display: '扩展请求尚未完成核实。' },
  { language: 'en' as const, error: 'fixturePluginAdmissionFailed', unknown: false, display: 'The extension request is still being verified.' },
  { language: 'en' as const, error: 'Native session: permission denied (EACCES)', unknown: false, display: 'Native session: permission denied (EACCES)' },
  { language: 'en' as const, error: 'fixturePluginAdmissionFailed', unknown: true, display: '' },
])('presents a follow-up failure in the current locale without changing its admission state: $language/$unknown/$error', async scenario => {
  const previousLanguage = i18nService.getLanguage();
  const release = i18nService.registerPluginTranslations('send-error-fixture', {
    en: { fixturePluginAdmissionFailed: 'The extension request is still being verified.' },
    zh: { fixturePluginAdmissionFailed: '扩展请求尚未完成核实。' },
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const dispatchEvent = vi.fn();
  const abort = vi.fn().mockResolvedValue({ success: true });
  const failSessionRun = vi.fn();
  const refreshSessionRuntimeActivity = vi.fn();
  const operation = { cancelled: false };
  class ToastEvent {
    constructor(public readonly type: string, public readonly init: { detail: string }) {}
    get detail() { return this.init.detail; }
  }
  const error = Object.assign(new Error(scenario.error), { code: 'NATIVE_ADMISSION_REJECTED' });
  try {
    i18nService.setLanguage(scenario.language, { persist: false });
    const onFailure = runInNewContext(callbackScript, {
      operation, explicitPlugin: true, nativeSendIssued: false, localCommand: false,
      currentSession: { id: 'source' }, clientTurnId: 'exact-client',
      runTimingId: 'receipt', requestUnknown: scenario.unknown, goalEdit: false,
      coworkService: { failSessionRun, refreshSessionRuntimeActivity },
      window: { dispatchEvent, electron: { cowork: { abortPluginSubmissionBeforeSend: abort } } },
      CustomEvent: ToastEvent, Error, i18nService,
    }) as (error: Error) => Promise<void>;
    await onFailure(error);

    const detail = scenario.unknown
      ? i18nService.t('coworkSendOutcomeUnknown')
      : i18nService.t('coworkErrorSessionStartFailed').replace('{error}', scenario.display);
    expect(dispatchEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'app:showToast', detail }),
    );
    expect(error.message).toBe(scenario.error);
    expect(error.code).toBe('NATIVE_ADMISSION_REJECTED');
    expect(operation.cancelled).toBe(true);
    expect(abort).toHaveBeenCalledExactlyOnceWith({ sessionId: 'source', clientTurnId: 'exact-client' });
    expect(failSessionRun).toHaveBeenCalledTimes(scenario.unknown ? 0 : 1);
    expect(refreshSessionRuntimeActivity).toHaveBeenCalledTimes(scenario.unknown ? 1 : 0);
  } finally {
    release();
    i18nService.setLanguage(previousLanguage, { persist: false });
    warn.mockRestore();
  }
});

function composerSubmissionFixture() {
  const sessionKey = 'agent:main:justdo:source';
  const sendMessage = vi.fn().mockResolvedValue(undefined);
  const hasPendingManualCompaction = vi.fn().mockReturnValue(false);
  const beginSessionRun = vi.fn().mockResolvedValue({ id: 'receipt' });
  const reconcileSessionPermissionMode = vi.fn().mockResolvedValue({ success: true, workspaceRoot: '/project' });
  const refreshSessionRuntimeActivity = vi.fn();
  const dispatchEvent = vi.fn();
  const pending = new Map();
  const send = runInNewContext(sendHandlerScript, {
    currentSession: { id: 'source' },
    currentGatewaySessionKey: sessionKey,
    currentGatewaySessionKeyRef: { current: sessionKey },
    ensureOpenClawReadyForSubmit: () => true,
    pendingStartRef: { current: null },
    pendingMessageSubmissionsRef: { current: pending },
    hasPendingMessageSubmission: (sessionId: string) => pending.has(sessionId),
    chatWrapperRef: { current: { sendMessage, hasPendingManualCompaction, hasUnconfirmedQueuedInput: () => false } },
    goalPresence: { sessionId: 'source', ready: true },
    coworkService: { beginSessionRun, reconcileSessionPermissionMode, refreshSessionRuntimeActivity },
    resolveComposerSubmissionStartedAt: () => 123,
    resolveSlashInput, SlashCommandExecution, createSessionSubmission, submitCoworkMessage,
    executionRuntimeId: 'openclaw',
    parseBrowserAnnotationPrompt: () => null,
    readAppInput: () => undefined,
    window: { dispatchEvent },
    i18nService, CustomEvent, crypto,
  }) as (prompt: string, attachments?: undefined, gatewayPrompt?: string, submission?: {
    clientTurnId: string;
    interpretSlashCommands: boolean;
  }) => Promise<boolean>;
  return { send, sessionKey, sendMessage, hasPendingManualCompaction, beginSessionRun,
    reconcileSessionPermissionMode, refreshSessionRuntimeActivity, dispatchEvent };
}

test.each(['before', 'after'] as const)('allows another send when compaction settles %s its RPC returns', async terminalOrder => {
  const fixture = composerSubmissionFixture();
  let finishNativeOperation!: () => void;
  let returnRpc!: () => void;
  const rpc = new Promise<void>(resolve => { returnRpc = resolve; });
  fixture.sendMessage.mockImplementationOnce((_text, _attachments, _gateway, options: {
    onLocalCommandSettled: () => void;
  }) => {
    finishNativeOperation = options.onLocalCommandSettled;
    fixture.hasPendingManualCompaction.mockReturnValue(true);
    return rpc;
  });

  const compaction = fixture.send('/compact');
  await vi.waitFor(() => expect(finishNativeOperation).toBeTypeOf('function'));
  expect(fixture.reconcileSessionPermissionMode).toHaveBeenCalledExactlyOnceWith('source');
  expect(fixture.beginSessionRun).not.toHaveBeenCalled();
  expect(fixture.sendMessage).toHaveBeenCalledWith('/compact', undefined, undefined,
    expect.objectContaining({ expectedSessionKey: fixture.sessionKey }));
  if (terminalOrder === 'after') {
    // The controller can return after a transport error and still own the pending operation.
    returnRpc();
    await expect(compaction).resolves.toBe(true);
  }
  await expect(fixture.send('still compacting')).resolves.toBe(false);
  expect(fixture.beginSessionRun).not.toHaveBeenCalled();

  fixture.hasPendingManualCompaction.mockReturnValue(false);
  finishNativeOperation();
  await expect(compaction).resolves.toBe(true);

  await expect(fixture.send('next message')).resolves.toBe(true);
  expect(fixture.beginSessionRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ sessionId: 'source', expectedWorkspaceRoot: '/project' }),
    { allowFollowup: false },
  );
  expect(fixture.sendMessage).toHaveBeenLastCalledWith('next message', undefined, undefined,
    expect.objectContaining({ clientTurnId: expect.any(String), onRunBound: expect.any(Function) }));
  returnRpc();
  expect(fixture.dispatchEvent).not.toHaveBeenCalled();
});

test('a stale local compaction submission releases the Composer without a chat-send error', async () => {
  const fixture = composerSubmissionFixture();
  fixture.sendMessage.mockRejectedValueOnce(new Error('The message submission context changed'));
  await expect(fixture.send('/compact')).resolves.toBe(false);
  expect(fixture.beginSessionRun).not.toHaveBeenCalled();
  expect(fixture.refreshSessionRuntimeActivity).not.toHaveBeenCalled();
  expect(fixture.dispatchEvent).not.toHaveBeenCalled();

  await expect(fixture.send('/compact', undefined, undefined, {
    clientTurnId: 'literal-turn', interpretSlashCommands: false,
  })).resolves.toBe(true);
  expect(fixture.beginSessionRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ clientTurnId: 'literal-turn' }), { allowFollowup: false },
  );
  expect(fixture.sendMessage).toHaveBeenLastCalledWith('/compact', undefined, undefined,
    expect.objectContaining({ interpretSlashCommands: false, clientTurnId: 'literal-turn' }));
});
