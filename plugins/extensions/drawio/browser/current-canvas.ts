import type { McpAppAdapterBridge, McpAppAdapterSource, McpAppPreparedCanvas } from '@app-plugin/sdk/mcp-app';

import {
  type DiagramSnapshot,
  DRAWIO_APPLY_TOOL,
  DRAWIO_CANVAS_EVENT,
  DRAWIO_SNAPSHOT_TOOL,
} from '../contracts';

interface CanvasHost {
  source: Readonly<McpAppAdapterSource>;
  viewId: () => string;
  diagramId: string;
  bridge: McpAppAdapterBridge;
  current: () => boolean;
  canPrepare: () => boolean;
  priority: () => number;
  request: <T>(input: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;
  release: (token: string) => Promise<unknown>;
  subscribe: (listener: (event: { event: string }) => void) => () => void;
  onSuspend: (listener: () => void) => () => void;
  onPreparedRunActivity?: (listener: (active: boolean) => void) => () => void;
  register: (
    prepare: (signal?: AbortSignal) => Promise<McpAppPreparedCanvas>,
  ) => () => void;
}
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
function readSnapshot(value: unknown, diagramId: string): DiagramSnapshot {
  const item = object(value);
  if (
    item.diagramId !== diagramId ||
    typeof item.xml !== 'string' ||
    new TextEncoder().encode(item.xml).length > 1024 * 1024 ||
    typeof item.title !== 'string' ||
    typeof item.contentStamp !== 'string' ||
    item.contentStamp.length > 128
  )
    throw new Error('Invalid diagram snapshot');
  return item as unknown as DiagramSnapshot;
}

/** Browser-only plugin adapter; the host supplies the already-admitted native identity. */
export function connectCurrentDiagram(host: CanvasHost) {
  let token = '';
  let retiredToken = '';
  let retireOnPrepare = false;
  let epoch = 0;
  let preparationEpoch = 0;
  let disposed = false;
  let polling = false;
  let notifiedWhilePolling = false;
  let preparedRunActive = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const current = () => !disposed && host.current();
  const canPrepare = () => current() && host.canPrepare();
  const stopFallback = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const retire = () => {
    epoch++;
    preparationEpoch++;
    notifiedWhilePolling = false;
    stopFallback();
    retireOnPrepare = true;
    if (token) retiredToken = token;
    token = '';
    // Exact-owner cleanup also cancels preparations whose response was lost.
    void host.release('').catch(() => undefined);
  };
  const stopSuspension = host.onSuspend(() => {
    // Navigation cancels an unfinished send preparation, but an already frozen
    // native run keeps its original editor and exact next/apply/ack route.
    if (!current() || !token) retire();
    else preparationEpoch++;
  });
  const unregister = host.register(async signal => {
    const revision = preparationEpoch;
    const unchanged = () => canPrepare() && revision === preparationEpoch && !signal?.aborted;
    if (!unchanged()) throw new Error('Diagram editor unavailable');
    const result = await host.bridge.callTool({ name: DRAWIO_SNAPSHOT_TOOL, arguments: {} }, { signal });
    if (!unchanged() || result.isError) throw new Error('Could not prepare diagram');
    const snapshot = readSnapshot(result.structuredContent, host.diagramId);
    const prepared = await host.request<{ token: string }>(
      {
        action: 'prepare',
        source: host.source,
        snapshot,
        token: token || retiredToken,
        retire: retireOnPrepare,
      },
      signal,
    ).catch(error => {
      // A lost first response may leave a token on this exact editor owner.
      if (!token && revision === preparationEpoch && canPrepare()) retireOnPrepare = true;
      throw error;
    });
    if (!unchanged() || typeof prepared.token !== 'string') {
      if (typeof prepared.token === 'string' && prepared.token !== token)
        void host.release(prepared.token).catch(() => undefined);
      throw new Error('Diagram preparation changed');
    }
    token = prepared.token;
    retiredToken = '';
    retireOnPrepare = false;
    startFallback();
    return { token, viewId: host.viewId(), priority: host.priority() };
  });
  const poll = async () => {
    if (!token || !current()) {
      stopFallback();
      return;
    }
    if (polling) return;
    const revision = epoch;
    const activeToken = token;
    const unchanged = () => current() && revision === epoch && token === activeToken;
    polling = true;
    try {
      const result = await host.request<{ operation: Record<string, unknown> | null }>({
        action: 'next',
        token: activeToken,
      });
      if (!unchanged() || !result.operation) return;
      const operation = result.operation;
      if (operation.diagramId !== host.diagramId || typeof operation.operationId !== 'string')
        return;
      // Readiness/binding are checked again after the authenticated take. The
      // server marks take as dispatched, so failures here are never replayed.
      if (!unchanged()) return;
      const applied = await host.bridge.callTool({ name: DRAWIO_APPLY_TOOL, arguments: operation });
      if (!unchanged() || applied.isError) return;
      const ack = object(applied.structuredContent);
      if (ack.operationId !== operation.operationId) return;
      if (ack.status === 'applied') readSnapshot(ack.snapshot, host.diagramId);
      else if (ack.status !== 'conflict' && ack.status !== 'failed') return;
      await host.request({
        action: 'ack',
        token: activeToken,
        operationId: operation.operationId,
        result: ack,
      });
    } catch {
      /* An unconfirmed dispatch remains unknown; never apply it again. */
    } finally {
      polling = false;
      if (notifiedWhilePolling) {
        notifiedWhilePolling = false;
        void poll();
      }
    }
  };
  const unsubscribe = host.subscribe(event => {
    if (event.event !== DRAWIO_CANVAS_EVENT) return;
    if (polling) notifiedWhilePolling = true;
    else void poll();
  });
  // Recover missed notifications only while a prepared run owns this canvas.
  // The view retains the original run across navigation until its exact terminal.
  const startFallback = () => {
    if (preparedRunActive && token && current()) timer ??= setInterval(() => void poll(), 3000);
  };
  const stopRunActivity = host.onPreparedRunActivity?.(active => {
    preparedRunActive = active;
    if (active) startFallback();
    else stopFallback();
  });
  return () => {
    disposed = true;
    stopFallback();
    stopRunActivity?.();
    unsubscribe();
    unregister();
    stopSuspension();
  };
}
