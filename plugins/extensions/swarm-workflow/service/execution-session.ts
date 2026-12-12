import type { AppExecutionSessionQuery } from '@app-plugin/sdk/execution-source';

import type { WorkflowContext } from './context';

/** Read-only association; Native invocation policy remains the tool's authority. */
export async function readWorkflowExecutionSession(
  context: WorkflowContext,
  query: AppExecutionSessionQuery,
  isCallerCurrent?: () => boolean,
) {
  if (
    !query.runId ||
    (query.ownerPluginId !== undefined && query.ownerPluginId !== context.api.id)
  )
    return null;
  const runId = query.runId;
  const { store, engine } = context.ensure();
  const generation = context.state.generation;
  const isCurrent = () => context.state.generation === generation && isCallerCurrent?.() !== false;
  const locate = () => {
    if (!isCurrent()) return null;
    const current = context.ensure();
    if (current.store !== store || current.engine !== engine) return null;
    // The same transaction that persists a dispatch also indexes its intended run.
    const owner = store.batches.owner(query.sessionKey, runId);
    const flow = owner && store.get(owner.flowId, owner.nodeId);
    const node = flow?.nodes.find(item => item.id === owner?.nodeId);
    if (
      !flow ||
      !node ||
      node.sessionKey !== query.sessionKey ||
      !['running', 'paused', 'blocked'].includes(flow.status) ||
      !['preparing', 'running', 'uncertain'].includes(node.status) ||
      !node.dispatch ||
      runId !== (node.runId ?? node.intendedRunId)
    )
      return null;
    return {
      flow,
      node,
      fingerprint: JSON.stringify([
        flow.id,
        flow.parentKey,
        flow.parentId,
        flow.status,
        flow.controlVersion,
        node.id,
        node.sessionKey,
        node.agentId,
        node.attempt,
        node.status,
        node.runId,
        node.intendedRunId,
        node.dispatch.createdAt,
      ]),
    };
  };
  const before = locate();
  if (!before) return null;
  const { captureSessionEntryCurrentCheckAsync: capture } =
    await import('openclaw/plugin-sdk/session-binding-runtime');
  if (!isCurrent()) return null;
  const child = await capture({ agentId: before.node.agentId, sessionKey: query.sessionKey,
    fields: ['pluginOwnerId'], isActive: isCurrent });
  let parent: Awaited<ReturnType<typeof capture>> | undefined;
  try {
    const native = child.entry;
    if (!isCurrent() || native?.sessionId !== query.nativeSessionId ||
      (query.lifecycleRevision !== undefined && (native.lifecycleRevision ?? null) !== query.lifecycleRevision) ||
      (native.pluginOwnerId !== undefined && native.pluginOwnerId !== context.api.id)) return null;
    parent = await capture({ agentId: before.flow.agentId, sessionKey: before.flow.parentKey,
      matchGeneration: false, fields: ['sessionId'], isActive: isCurrent });
    if (!isCurrent() || parent.entry?.sessionId !== before.flow.parentId) return null;

    // Native's exact live receipt independently confirms a persisted dispatch.
    const run = await context.nativeSubagent().describeRun({ runId });
    if (run.runId !== runId || run.sessionKey !== query.sessionKey || run.executionSettled ||
      (run.state !== 'accepted' && run.state !== 'running')) return null;
    const current = locate();
    if (!current || current.fingerprint !== before.fingerprint) return null;
    try {
      child.source();
      parent.source();
    } catch {
      return null;
    }
    return {
      sessionKey: query.sessionKey,
      nativeSessionId: query.nativeSessionId,
      runId,
      parentKey: current.flow.parentKey,
      parentNativeSessionId: current.flow.parentId,
      label: `${current.node.agentName} · ${current.node.title}`
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .trim()
        .slice(0, 256),
    };
  } finally {
    parent?.release();
    child.release();
  }
}
