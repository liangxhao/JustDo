import { createHash } from 'node:crypto';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import type { DiagramUpdateReceipt } from './contracts';

export type SnapshotIdentity = Pick<
  DiagramUpdateReceipt,
  'source' | 'diagramId' | 'operationId' | 'toolCallId' | 'runId'
>;

function snapshotKey(identity: SnapshotIdentity, digest: string) {
  const { source, diagramId, operationId, toolCallId, runId } = identity;
  return createHash('sha256')
    .update(JSON.stringify([
      source.agentId, source.sessionKey, source.sessionId, source.originViewId,
      diagramId, operationId, toolCallId, runId, digest,
    ]))
    .digest('hex');
}

function openSnapshotStore(api: OpenClawPluginApi) {
  return api.runtime.state.openBlobStore<null>({
    namespace: 'canvas-snapshots',
    maxEntries: 128,
    maxBytesPerEntry: 1024 * 1024,
    maxBytesPerNamespace: 64 * 1024 * 1024,
    overflowPolicy: 'evict-oldest',
  });
}

/** Store only already-applied XML, outside the active transcript append. */
export async function saveDiagramSnapshot(api: OpenClawPluginApi, receipt: DiagramUpdateReceipt) {
  try {
    const { isIncognitoSessionKey } = await import('openclaw/plugin-sdk/session-key-runtime');
    if (isIncognitoSessionKey(receipt.source.sessionKey)) return;
    const bytes = Buffer.from(receipt.xml);
    const digest = createHash('sha256').update(bytes).digest('hex');
    await openSnapshotStore(api).registerIfAbsent(snapshotKey(receipt, digest), bytes, null);
    return digest;
  } catch {
    // The update already succeeded. Preserve its normal result if snapshots are unavailable.
    return;
  }
}

/** Call only after the native result has proved ownership of this exact update. */
export async function readDiagramSnapshot(
  api: OpenClawPluginApi,
  identity: SnapshotIdentity,
  digest: string,
) {
  try {
    const entry = await openSnapshotStore(api).lookup(snapshotKey(identity, digest));
    if (entry && createHash('sha256').update(entry.bytes).digest('hex') === digest)
      return Buffer.from(entry.bytes).toString('utf8');
  } catch {
    // The original accepted input remains available after an eviction or read failure.
  }
}
