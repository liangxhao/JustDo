import { randomUUID } from 'node:crypto';

import type { Debugger, Event } from 'electron';

import { pageTask, type PageTask } from './browser-page.js';

export interface BrowserFileInputReference {
  scope: string;
  ref: string;
  url: string;
  testing: boolean;
  background?: boolean;
}

interface ExecutionContext {
  id: number;
  uniqueId?: string;
  auxData?: { frameId?: string; isDefault?: boolean; type?: string };
}

const inspectSource = '(' + pageTask.toString() + ')';

function unavailable() {
  return Object.assign(new Error('The approved file input is no longer available. Refresh the page snapshot.'), {
    code: 'BROWSER_NOT_DISPATCHED',
  });
}

// Serialized into the same isolated world which owns the approved page references.
function findFileInput(inspect: typeof pageTask, task: PageTask, ref: string) {
  const result = inspect(task);
  if (typeof result !== 'string' || (JSON.parse(result) as { kind?: string }).kind !== 'file') return null;

  const world = globalThis as typeof globalThis & { browserTargets?: {
    scope: string;
    document: Document;
    references: Map<string, { node: HTMLElement }>;
  } };
  const registry = world.browserTargets;
  if (registry?.scope !== task.scope || registry.document !== document) return null;
  const node = registry.references.get(ref)?.node as HTMLInputElement | undefined;
  return node?.localName === 'input' && node.namespaceURI === 'http://www.w3.org/1999/xhtml' && node.isConnected &&
    node.type === 'file' && !node.matches(':disabled') && !node.webkitdirectory ? node : null;
}

export async function resolveBrowserFileInputReference(session: Debugger, frameId: string,
  reference: BrowserFileInputReference, assertCurrent: () => void) {
  const contexts = new Map<number, ExecutionContext>();
  const observe = (_event: Event, method: string, params: unknown) => {
    if (method !== 'Runtime.executionContextCreated') return;
    const { context } = (params ?? {}) as { context?: ExecutionContext };
    if (context?.auxData?.frameId === frameId && context.auxData.isDefault === false &&
        context.auxData.type === 'isolated' && Number.isSafeInteger(context.id)) {
      contexts.set(context.id, context);
    }
  };

  assertCurrent();
  const objectGroup = 'browser-file-input-' + randomUUID();
  let released = false;
  async function release() {
    if (released) return;
    released = true;
    if (session.isAttached()) {
      await session.sendCommand('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
      await session.sendCommand('Runtime.disable').catch(() => {});
    }
  }

  session.on('message', observe);
  try {
    await session.sendCommand('Runtime.enable');
    assertCurrent();

    const task: PageTask = {
      id: randomUUID(), scope: reference.scope, url: reference.url,
      request: { action: 'click', ref: reference.ref },
      approved: false, workspaceFiles: true, extendedObservation: true, fileInput: {}, expires: Date.now() + 5000,
      testing: reference.testing, background: reference.background,
    };
    const expression = '(' + findFileInput.toString() + ')(' + inspectSource + ', ' +
      JSON.stringify(task) + ', ' + JSON.stringify(reference.ref) + ')';

    for (const { id, uniqueId } of contexts.values()) {
      assertCurrent();
      // A recently destroyed frame may still appear in the Runtime notification list.
      const result = await session.sendCommand('Runtime.evaluate', {
        expression, objectGroup, ...(uniqueId ? { uniqueContextId: uniqueId } : { contextId: id }),
      }).catch(() => undefined) as { exceptionDetails?: unknown; result?: { objectId?: string; className?: string } } | undefined;
      assertCurrent();
      if (!result?.exceptionDetails && result?.result?.className === 'HTMLInputElement' && result.result.objectId)
        return { objectId: result.result.objectId, release };
    }
    throw unavailable();
  } catch {
    await release();
    assertCurrent();
    throw unavailable();
  } finally {
    session.off('message', observe);
  }
}
