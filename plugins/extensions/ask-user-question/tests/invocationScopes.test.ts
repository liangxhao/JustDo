import { createAppExecutionSourceBindings } from '@app-plugin/sdk/execution-source';
import { expect, test } from 'vitest';

import { prepareTestSessionEntry } from '../../../../tests/plugins/host/prepareTestSessionEntry';
import { AskUserInvocationScopes } from '../invocation';

const context = {
  toolName: 'ask_user_question',
  sessionKey: 'agent:main:subagent:worker',
  sessionId: 'native-child',
  runId: 'run-one',
  toolCallId: 'tool-one',
};

test('uses the observed run and current V2 session to bind the question', async () => {
  let entry = {
    sessionId: 'native-child',
    lifecycleRevision: 'revision-one',
    pluginOwnerId: 'swarm-workflow',
  };
  const scopes = new AskUserInvocationScopes();
  const readEntry = () => entry;
  const factory = { ...context, assertInvocationCurrent() {} };
  scopes.observe(context);
  const call = await scopes.claim(factory, context.toolCallId, async () => prepareTestSessionEntry(readEntry));
  expect(call.source).toMatchObject({
    runId: 'run-one',
    nativeSessionId: 'native-child',
    lifecycleRevision: 'revision-one',
    ownerPluginId: 'swarm-workflow',
  });
  entry = { ...entry, sessionId: 'replacement' };
  expect(call.assertCurrent).toThrow();
});

test('exact run binding overrides borrowed source metadata and cannot follow another incarnation', async () => {
  const scopes = new AskUserInvocationScopes();
  const readEntry = () => ({
    sessionId: 'native-child',
    lifecycleRevision: 'r',
  });
  scopes.observe(context);
  const toolBindings = createAppExecutionSourceBindings({
    sessionKey: context.sessionKey,
    nativeSessionId: context.sessionId,
    lifecycleRevision: 'r',
    ownerPluginId: 'agent-team',
  });
  const call = await scopes.claim(
    { ...context, toolBindings, assertInvocationCurrent() {} },
    context.toolCallId,
    async () => prepareTestSessionEntry(readEntry),
  );
  expect(call.source.ownerPluginId).toBe('agent-team');
  scopes.observe({ ...context, runId: 'run-two', toolCallId: 'tool-two' });
  const wrongBinding = createAppExecutionSourceBindings({
    sessionKey: context.sessionKey,
    nativeSessionId: 'different-native',
    ownerPluginId: 'agent-team',
  });
  await expect(
    scopes.claim(
      { ...context, toolBindings: wrongBinding, assertInvocationCurrent() {} },
      'tool-two',
      async () => prepareTestSessionEntry(readEntry),
    ),
  ).rejects.toThrow('current native');
  scopes.observe({ ...context, runId: 'ordinary-run', toolCallId: 'ordinary-call' });
  const ordinary = await scopes.claim(
    { ...context, assertInvocationCurrent() {} },
    'ordinary-call',
    async () => prepareTestSessionEntry(readEntry),
  );
  expect(ordinary.source.ownerPluginId).toBeUndefined();
});

test('a sibling after-hook cannot retire another run, while own abort does', async () => {
  const scopes = new AskUserInvocationScopes();
  const readEntry = () => ({
    sessionId: 'native-child',
  });
  const abort = new AbortController();
  scopes.observe({ ...context, abortSignal: abort.signal });
  scopes.finish({ ...context, runId: 'sibling-run' });
  const call = await scopes.claim(
    { ...context, assertInvocationCurrent() {} },
    context.toolCallId,
    async () => prepareTestSessionEntry(readEntry),
  );
  expect(call.assertCurrent).not.toThrow();
  abort.abort();
  expect(call.assertCurrent).toThrow();
});

test('an overlapping native call ID cannot borrow the other run identity', async () => {
  const scopes = new AskUserInvocationScopes();
  const readEntry = () => ({ sessionId: context.sessionId });
  const factory = { ...context, assertInvocationCurrent() {} };
  const other = { ...context, runId: 'run-two' };
  scopes.observe(context);
  scopes.observe(other);

  await expect(scopes.claim(factory, context.toolCallId, async () => prepareTestSessionEntry(readEntry))).rejects.toThrow('current native');
  scopes.finish(context);
  expect((await scopes.claim(factory, other.toolCallId, async () => prepareTestSessionEntry(readEntry))).source.runId).toBe(other.runId);
});
