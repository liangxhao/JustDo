import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalWebLaunchInput, WebLaunchMethod as Method } from '../../../plugins/chrome-extensions/browser-control/contracts/webLaunch.js';
import type {
  ExternalConversationAction, ExternalConversationEvent, ExternalThread, WebsiteAdmissionRequest,
} from '../../shared/external-conversations.js';
import { PermissionMode, Status } from '../../shared/protocol.js';
import type { AppServerPeer } from '../clients/appServer/binding.js';
import { AppServerErrorCode, AppServerRpcError } from '../clients/appServer/protocol/appServerProtocol.js';
import { createChromeWebLaunch } from './web-launch.js';

test('website first-use draft, exact native input and terminal result remain confined to the original document', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'website-receipt-'));
  const file = join(directory, 'receipts.json');
  const service = createChromeWebLaunch({ file });
  const scope = 'a'.repeat(64);
  let owner = { scope, generation: 'original-process' };
  const thread: ExternalThread = {
    id: 'chrome-thread', source: 'chrome', title: 'Thread', model: 'test/model',
    permissionMode: PermissionMode.Full, status: Status.Ready, hasMessages: true, createdAt: 1, updatedAt: 2,
  };
  const actions: ExternalConversationAction[] = [];
  let beforeAdmission: ((request: WebsiteAdmissionRequest) => Promise<void>) | undefined;
  let hostAvailable = true;
  let lastTurn: ExternalThread['lastTurn'];
  const peer: AppServerPeer = {
    clientId: 'owner',
    context: { getClientName: () => 'browser-web-launch-background', notify: () => {}, isClosed: () => false },
    thread: async () => thread,
    observe: async () => thread,
    isSubscribed: () => true,
    isObserved: () => true,
    owner: () => owner,
    async withThreadOwner(action, expectedScope, operation) {
      const { thread: current } = await peer.request(action, { scope: expectedScope, readOnly: true });
      const binding = current?.binding;
      assert.ok(binding?.scope === expectedScope && 'generation' in binding);
      return operation(binding);
    },
    request: async (action, requested) => {
      actions.push(action);
      if (action.kind === 'create') return { ok: true, thread: { ...thread, binding: owner } };
      if (requested?.scope !== owner.scope) throw new Error('Wrong model profile');
      if (action.kind === 'stop') assert.deepEqual(requested, owner);
      if (action.kind === 'send') {
        assert.deepEqual(requested, owner);
        if (!hostAvailable) throw new AppServerRpcError(AppServerErrorCode.Console, 'Host unavailable');
        const request = { websiteAdmission: 'nonce', clientId: 'owner',
          sessionId: action.sessionId, clientTurnId: action.clientTurnId };
        assert.equal(action.websiteAdmission, true);
        assert.equal(await service.admit({ ...request, clientId: 'other-peer' }, owner), false);
        assert.equal(await service.admit(request, { ...owner, generation: 'wrong-generation' }), false);
        await beforeAdmission?.(request);
        if (!await service.admit(request, owner)) throw new AppServerRpcError(AppServerErrorCode.Console, 'Denied', { requestSent: false });
        assert.equal(await service.admit(request, owner), false);
        return { ok: true, runId: 'native-run' };
      }
      return { ok: true, thread: { ...thread, binding: owner, lastTurn }, view: {
        sessionId: thread.id, status: Status.Ready,
        messages: [{ id: 'native-run', role: 'user', text: '/review the request' },
          { id: 'reply', role: 'assistant', text: 'Exact final result' }],
      } };
    },
  };
  const call = service.operations(peer);
  const source = {
    chromeInstanceId: 'chrome', windowInstanceId: 'window', windowId: 1, tabId: 2, frameId: 0,
    documentId: 'document', channelGeneration: 1, origin: 'https://portal.example.test',
  };
  type Reply = Awaited<ReturnType<typeof call[string]>> & {
    receipt: { launchId: string; request: { status: string }; execution: { executionSettled: boolean; status: string };
      output: { status: string; text?: string }; input?: { text: string } };
    internal: { composeRevision: number; documentLeaseId: string; requiresSendConfirmation: boolean; notSent?: true };
  };
  try {
    const { revision } = await call[Method.SitesWrite]({
      expectedRevision: 0, origin: source.origin, enabled: true, allowSend: true, allowResult: false,
    });
    const input = { prompt: '/review the request', mode: 'send' as const, result: 'final' as const };
    const prepare = { source, input, requestId: 'request-1', bindingRevision: 1, clickSequence: 1,
      connectionOnly: true, expectedPolicyRevision: revision,
      payloadDigest: createHash('sha256').update(canonicalWebLaunchInput(input)).digest('hex') };
    const draft = await call[Method.Prepare](prepare) as Reply;
    assert.equal(draft.internal.requiresSendConfirmation, true);
    const same = await call[Method.Prepare](prepare) as Reply;
    assert.equal(same.receipt.launchId, draft.receipt.launchId);
    assert.equal(actions.filter(action => action.kind === 'create').length, 1);
    const submit = { launchId: draft.receipt.launchId, composeRevision: draft.internal.composeRevision,
      input: { prompt: input.prompt, permissionMode: 'full' }, shareResult: true, shareInput: true };
    const unownedFile = join(directory, 'unowned.json');
    const unowned = JSON.parse(await readFile(file, 'utf8'));
    delete unowned.receipts[0].threadScope;
    await writeFile(unownedFile, JSON.stringify(unowned));
    const unownedService = createChromeWebLaunch({ file: unownedFile });
    try {
      const before = actions.length;
      await assert.rejects(Promise.resolve().then(() => unownedService.operations(peer)[Method.Submit]({ ...submit, submission: 'confirmed' })),
        /NATIVE_UNAVAILABLE/);
      assert.equal(actions.length, before);
    } finally { await unownedService.close(); }
    await assert.rejects(Promise.resolve().then(() => call[Method.Submit]({ ...submit, submission: 'automatic' })),
      /CONFIRMATION_REQUIRED/);
    owner = { scope: 'b'.repeat(64), generation: 'other-profile' };
    const wrongProfile = await call[Method.Submit]({ ...submit, submission: 'confirmed' }) as Reply;
    assert.equal(wrongProfile.internal.notSent, true);
    assert.equal(actions.some(action => action.kind === 'send'), false);
    owner = { scope, generation: 'restarted-process' };
    await call[Method.Submit]({ ...submit, submission: 'confirmed' });
    const action = actions.find(action => action.kind === 'send');
    assert.ok(action);
    const beforeStop = actions.length;
    await call[Method.Stop]({ launchId: draft.receipt.launchId });
    assert.deepEqual(actions.slice(beforeStop).map(command => command.kind), ['read', 'stop']);
    const reference = { source, launchId: draft.receipt.launchId, documentLeaseId: draft.internal.documentLeaseId };
    const inFlight = await readFile(file, 'utf8');
    const recoveredFile = join(directory, 'restarted.json');
    await writeFile(recoveredFile, inFlight);
    const restarted = createChromeWebLaunch({ file: recoveredFile });
    try {
      const read = restarted.operations(peer)[Method.Read];
      lastTurn = { clientTurnId: action.clientTurnId, runId: 'other-run', outcome: 'completed', executionSettled: true };
      const wrongRun = await read(reference) as Reply;
      assert.deepEqual(wrongRun.receipt.execution, { executionSettled: false, status: 'unknown' });
      lastTurn = { ...lastTurn, runId: 'native-run', clientTurnId: 'other-client-turn' };
      const wrongTurn = await read(reference) as Reply;
      assert.equal(wrongTurn.receipt.execution.executionSettled, false);
      lastTurn = { ...lastTurn, clientTurnId: action.clientTurnId };
      const beforeRecovery = actions.length;
      await assert.rejects(Promise.resolve().then(() => read({
        ...reference, source: { ...source, documentId: 'replacement' },
      })), /EXPIRED/);
      assert.equal(actions.length, beforeRecovery);
      const recovered = await read(reference) as Reply;
      assert.deepEqual(recovered.receipt.execution, { executionSettled: true, status: 'completed' });
      assert.equal(recovered.receipt.output.text, 'Exact final result');
      assert.equal(recovered.receipt.input, undefined);
      assert.deepEqual(actions.slice(beforeRecovery).map(command => command.kind), ['read']);
      const recoveredState = await readFile(recoveredFile, 'utf8');
      assert.equal(JSON.parse(recoveredState).receipts[0].settled, true);
      assert.doesNotMatch(recoveredState, /review the request|Exact final result/);
    } finally { await restarted.close(); }

    const unacknowledged = JSON.parse(inFlight);
    Object.assign(unacknowledged.receipts[0], {
      status: 'submitting', execution: 'not-started', run: undefined, result: 'none', shareResult: false, shareInput: false,
    });
    await writeFile(recoveredFile, JSON.stringify(unacknowledged));
    const privateRestart = createChromeWebLaunch({ file: recoveredFile });
    try {
      const read = privateRestart.operations(peer)[Method.Read];
      const recovered = await read(reference) as Reply;
      assert.equal(recovered.receipt.execution.executionSettled, true);
      assert.deepEqual(recovered.receipt.output, { status: 'not-requested' });
      assert.equal(JSON.parse(await readFile(recoveredFile, 'utf8')).receipts[0].run, 'native-run');
    } finally { await privateRestart.close(); }
    lastTurn = undefined;
    const event: ExternalConversationEvent = {
      externalConversationEvent: true, source: 'chrome', sessionId: thread.id, runId: 'native-run',
      clientTurnId: action.clientTurnId, clientId: peer.clientId,
      view: { sessionId: thread.id, status: Status.Ready, outcome: 'completed',
        messages: [{ id: 'native-run', role: 'user', text: '/review the request' },
          { id: 'reply', role: 'assistant', text: 'Exact final result' }] },
    };
    service.observe(event, owner);
    assert.equal((await call[Method.Read](reference) as Reply).receipt.execution.executionSettled, false);
    service.observe({ ...event, executionSettled: true }, { ...owner, scope: 'b'.repeat(64) });
    assert.equal((await call[Method.Read](reference) as Reply).receipt.execution.executionSettled, false);
    service.observe({ ...event, executionSettled: true }, owner);
    const final = await call[Method.Read](reference) as Reply;
    assert.equal(final.receipt.execution.executionSettled, true);
    assert.equal(final.receipt.output.text, 'Exact final result');
    assert.equal(final.receipt.input?.text, '/review the request');
    await assert.rejects(Promise.resolve().then(() => call[Method.Read]({
      ...reference, source: { ...source, documentId: 'replacement' },
    })), /EXPIRED/);
    const saved = await readFile(file, 'utf8');
    assert.doesNotMatch(saved, /review the request|Exact final result|restarted-process/);
    assert.equal(JSON.parse(saved).receipts[0].threadScope, scope);
    await call[Method.RevokeDocument](reference);
    await assert.rejects(Promise.resolve().then(() => call[Method.Read](reference)), /EXPIRED/);

    const secondSource = { ...source, documentId: 'second-document' };
    const second = await call[Method.Prepare]({ ...prepare, source: secondSource, requestId: 'request-2' }) as Reply;
    beforeAdmission = async () => {
      await call[Method.RevokeDocument]({ source: secondSource, documentLeaseId: second.internal.documentLeaseId });
    };
    const revoked = await call[Method.Submit]({ ...submit, launchId: second.receipt.launchId,
      composeRevision: second.internal.composeRevision, submission: 'confirmed' }) as Reply;
    assert.equal(revoked.receipt.request.status, 'cancelled');
    assert.equal(revoked.receipt.execution.status, 'not-started');
    assert.equal(revoked.internal.notSent, true);

    const third = await call[Method.Prepare]({ ...prepare, requestId: 'request-3', clickSequence: 2 }) as Reply;
    hostAvailable = false;
    const rejectedByHost = await call[Method.Submit]({ ...submit, launchId: third.receipt.launchId,
      composeRevision: third.internal.composeRevision, submission: 'confirmed' }) as Reply;
    assert.equal(rejectedByHost.receipt.request.status, 'awaiting-confirmation');
    assert.equal(rejectedByHost.receipt.execution.status, 'not-started');
    assert.equal(rejectedByHost.internal.notSent, true);
    const cancelled = await call[Method.Cancel]({ source, launchId: third.receipt.launchId,
      documentLeaseId: third.internal.documentLeaseId }) as Reply;
    assert.equal(cancelled.receipt.request.status, 'cancelled');
    assert.equal(cancelled.internal.notSent, true);

    const automatic = await call[Method.Prepare]({ ...prepare, requestId: 'request-4',
      clickSequence: 3, connectionOnly: undefined, expectedPolicyRevision: undefined,
      expectedQueuedPolicyRevision: revision }) as Reply;
    assert.equal(automatic.internal.requiresSendConfirmation, false);
    await call[Method.SendModeSet]({ expectedRevision: revision, sendMode: 'draft' });
    await assert.rejects(Promise.resolve().then(() => call[Method.Submit]({
      ...submit, launchId: automatic.receipt.launchId, composeRevision: automatic.internal.composeRevision,
      submission: 'automatic', shareResult: false, shareInput: false,
    })), /CONFIRMATION_REQUIRED/);
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
});
