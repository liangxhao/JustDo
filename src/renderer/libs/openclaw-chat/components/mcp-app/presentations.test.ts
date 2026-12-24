// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import { McpAppSession } from '../../gateway/mcp-app/mcp-app-session';
import { decodeMcpAppLaunch } from '../../pipeline/native-mcp-app';
import { McpAppAnchor } from './anchor';
import { getMcpAppPresentations, type McpAppPresentationAnchor } from './presentations';
import { McpAppView, type McpAppViewContext } from './view';

let release: () => void;
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(McpAppView.prototype, 'canReference', 'get').mockImplementation(function (
    this: McpAppView,
  ) {
    return this.context?.isCurrent() === true && !this.closed;
  });
  release = getMcpAppPresentations().retainWorkspace();
});
afterEach(async () => {
  release();
  document.body.replaceChildren();
  await new Promise(resolve => setTimeout(resolve, 30));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  let sessionId = 'incarnation';
  const request = vi.fn((_method: string) => new Promise<never>(() => {}));
  const client = { generation: 1, gatewayUrl: 'ws://127.0.0.1', request };
  const apps = new McpAppSession(() => ({
    client: client as never,
    generation: client.generation,
    sessionKey: 'agent:a:chat',
    sessionId,
    agentId: 'a',
    isCurrent: () => true,
  }));
  const context = (): McpAppViewContext => {
    const captured = sessionId;
    return {
      apps,
      sessionKey: 'agent:a:chat',
      presentationScope: 'conversation',
      isCurrent: () => sessionId === captured,
      canDraft: () => true,
      addDraft: async () => false,
      resume: () => (sessionId === captured ? context() : undefined),
    };
  };
  const preview = (id = 'mcp-app-one', server = 'example') =>
    decodeMcpAppLaunch({
      viewId: id,
      preview: {
        kind: 'canvas',
        mcpApp: {
          viewId: id,
          serverName: server,
          toolName: 'show',
          uiResourceUri: `ui://${server}/app`,
        },
        view: { id, title: 'Same title' },
        presentation: { target: 'assistant_message', sandbox: 'scripts' },
      },
    })!;
  const anchor = () => {
    const element = document.createElement('div') as unknown as McpAppPresentationAnchor;
    element.presentationChanged = vi.fn();
    document.body.append(element);
    return element;
  };
  return {
    manager: getMcpAppPresentations(),
    request,
    context,
    preview,
    anchor,
    replaceSession: () => {
      sessionId = 'replacement';
    },
  };
}

test('same admitted view shares one presentation; pin and unpin never close or launch an App', async () => {
  const f = fixture(),
    preview = f.preview();
  const entry = f.manager.acquire(f.anchor(), preview, f.context())!;
  expect(f.manager.acquire(f.anchor(), preview, f.context())).toBe(entry);
  const close = vi.spyOn(entry.view, 'closeApp');
  const reveal = vi.fn(),
    stop = f.manager.onReveal(reveal);
  f.manager.pin(entry);
  f.manager.pin(entry);
  expect(f.manager.entries).toHaveLength(1);
  expect(entry.pinned).toBe(true);
  const ordinal = entry.ordinal;
  f.manager.unpin(entry);
  f.manager.pin(entry);
  expect(entry.ordinal).toBe(ordinal);
  expect(entry.preview).toBe(preview);
  expect(entry.view.context?.sessionKey).toBe('agent:a:chat');
  expect(close).not.toHaveBeenCalled();
  expect(f.request.mock.calls.every(args => args[0] === 'mcp.app.view')).toBe(true);
  stop();
});

test('sidebar cleanup closes an idle pinned App and returns a canvas with a prepared run to its message', async () => {
  const f = fixture();
  const appAnchor = f.anchor();
  const app = f.manager.acquire(appAnchor, f.preview(), f.context())!;
  const canvas = f.manager.acquire(f.anchor(), f.preview('live-canvas'), f.context())!;
  vi.spyOn(canvas.view, 'retainOnNavigation', 'get').mockReturnValue(true);
  f.manager.pin(app);
  f.manager.pin(canvas);
  appAnchor.remove();
  f.manager.release(appAnchor, app);
  const dispose = vi.spyOn(app, 'dispose');

  await f.manager.closeSidebarApp(app);
  await f.manager.closeSidebarApp(canvas);

  expect(app.pinned).toBe(false);
  expect(app.view.closed).toBe(true);
  expect(dispose).toHaveBeenCalledOnce();
  expect(f.manager.entries).not.toContain(app);
  expect(canvas.pinned).toBe(false);
  expect(canvas.view.closed).toBe(false);
});

test('sidebar cleanup returns a pinned App to its message without interrupting context preparation', async () => {
  const f = fixture();
  const entry = f.manager.acquire(f.anchor(), f.preview(), f.context())!;
  f.manager.pin(entry);
  await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce());

  let finishPreparation!: () => void;
  const prepareContext = vi.fn((_signal?: AbortSignal) =>
    new Promise<void>(resolve => { finishPreparation = resolve; }),
  );
  // Supply the bridge's deferred preparation without loading an iframe.
  Reflect.set(Reflect.get(entry.view, 'resources'), 'prepareContext', prepareContext);
  entry.view.loading = false;

  const preparation = entry.view.prepareContext();
  expect(prepareContext).toHaveBeenCalledOnce();
  const [signal] = prepareContext.mock.calls[0];

  await f.manager.closeSidebarApp(entry);
  expect(entry.pinned).toBe(false);
  expect(entry.view.closed).toBe(false);
  expect(signal?.aborted).toBe(false);

  finishPreparation();
  await preparation;
  f.manager.pin(entry);
  await f.manager.closeSidebarApp(entry);
  expect(entry.view.closed).toBe(true);
});

test('a failed desktop App carrier shows progress while its explicit retry is pending', async () => {
  const f = fixture();
  const carrier = document.createElement('iframe');
  document.body.append(carrier);
  Object.defineProperty(carrier.contentWindow, 'ResizeObserver', { value: ResizeObserver });
  const doc = carrier.contentDocument!;
  const grant = {
    id: 'replacement-surface',
    url: `${location.origin}/workspace.html?surface=replacement`,
    frameName: 'replacement-surface',
  };
  Object.defineProperty(doc, 'URL', { value: grant.url });
  const root = doc.createElement('div');
  root.id = 'workspace-root';
  doc.body.append(root);
  let finish!: (value: typeof grant) => void;
  const prepareSurface = vi.fn()
    .mockRejectedValueOnce(new Error('Carrier unavailable'))
    .mockImplementationOnce(
      () => new Promise(resolve => { finish = resolve; }),
    );
  vi.stubGlobal('electron', {
    workspaceWindow: {
      prepareSurface,
      onSurfaceInvalidated: () => () => undefined,
      updateSurface: vi.fn(),
      closeSurface: vi.fn(),
    },
  });
  vi.spyOn(window, 'open').mockReturnValue(carrier.contentWindow);
  const anchor = new McpAppAnchor();
  anchor.preview = f.preview();
  anchor.context = f.context();
  document.body.append(anchor);
  await vi.waitFor(() =>
    expect(anchor.shadowRoot?.textContent).toContain(i18nService.t('mcpAppsUnavailable')),
  );
  expect(anchor.shadowRoot!.querySelector('.app-loading-indicator')).toBeNull();

  anchor.shadowRoot!.querySelector('button')!.click();
  await anchor.updateComplete;
  expect(anchor.shadowRoot!.querySelector('[role="status"]')?.textContent).toContain(
    i18nService.t('mcpAppsLoading'),
  );
  expect(anchor.shadowRoot!.querySelector('[role="status"] .app-loading-indicator')).not.toBeNull();
  expect(f.request).not.toHaveBeenCalled();

  finish(grant);
  await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce());
  expect(anchor.shadowRoot!.querySelector('.app-loading-indicator')).toBeNull();
  expect(root.querySelector('mcp-app-view')).toBe(f.manager.entries[0].view);
  expect(prepareSurface).toHaveBeenCalledTimes(2);
});

test('a navigation-only canvas is released once its exact run retention ends', async () => {
  const f = fixture(), anchor = f.anchor();
  const entry = f.manager.acquire(anchor, f.preview(), f.context())!;
  const retain = vi.spyOn(entry.view, 'retainOnNavigation', 'get').mockReturnValue(true);
  entry.view.context!.isCurrent = () => false;
  anchor.remove();
  f.manager.release(anchor, entry);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(f.manager.entries).toContain(entry);
  retain.mockReturnValue(false);
  // Native settlement publishes through the same App session notification.
  f.context().apps.refreshBinding();
  await Promise.resolve();
  expect(f.manager.entries).not.toContain(entry);
  expect(entry.view.isConnected).toBe(false);
});

test('copied or identity-mutated descriptors cannot create or merge a presentation', () => {
  const f = fixture(),
    preview = f.preview();
  expect(f.manager.acquire(f.anchor(), { ...preview }, f.context())).toBeUndefined();
  preview.descriptor!.serverName = 'other';
  expect(f.manager.acquire(f.anchor(), preview, f.context())).toBeUndefined();
  expect(f.manager.entries).toHaveLength(0);
});

test('same title and different views stay independent, with stable per-app ordinals', () => {
  const f = fixture();
  const one = f.manager.acquire(f.anchor(), f.preview(), f.context())!;
  const two = f.manager.acquire(f.anchor(), f.preview('mcp-app-two'), f.context())!;
  const other = f.manager.acquire(f.anchor(), f.preview('mcp-app-other', 'other'), f.context())!;
  expect([one.ordinal, two.ordinal, other.ordinal]).toEqual([1, 2, 1]);
  expect(f.manager.title(two)).toBe('Same title · #2');
  expect(f.manager.title(other)).toBe('Same title');
  f.manager.pin(one);
  f.manager.pin(two);
  expect(f.manager.entries.filter(entry => entry.pinned)).toHaveLength(2);
});

test('an unpinned reference waits for its history anchor without disposing its App', async () => {
  const f = fixture(),
    original = f.anchor(),
    preview = f.preview();
  const entry = f.manager.acquire(original, preview, f.context())!;
  f.manager.pin(entry);
  original.remove();
  f.manager.release(original, entry);
  f.manager.unpin(entry);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(entry.returnPending).toBe(true);
  expect(entry.view.isConnected).toBe(true);
  const returned = f.manager.acquire(f.anchor(), preview, f.context())!;
  expect(returned).toBe(entry);
  expect(returned.returnPending).toBe(false);
  expect(returned.view.fillContainer).toBe(false);
});

test('replacement native incarnations cannot take over the original retained instance', () => {
  const f = fixture(),
    preview = f.preview();
  const old = f.manager.acquire(f.anchor(), preview, f.context())!;
  f.manager.pin(old);
  f.replaceSession();
  const next = f.manager.acquire(f.anchor(), preview, f.context())!;
  expect(next).not.toBe(old);
  expect(next.view).not.toBe(old.view);
  expect(old.view.context?.isCurrent()).toBe(false);
  expect(old.pinned).toBe(true);
  expect(next.pinned).toBe(false);
});

test('a background canvas survives its disappearing message anchor and is reused when returning', async () => {
  const f = fixture(), original = f.anchor(), preview = f.preview();
  const entry = f.manager.acquire(original, preview, f.context())!;
  vi.spyOn(entry.view, 'retainOnNavigation', 'get').mockReturnValue(true);
  const context = entry.view.context!;
  context.isCurrent = () => false;
  original.remove();
  f.manager.release(original, entry);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(f.manager.entries).toContain(entry);
  expect(entry.view.isConnected).toBe(true);
  const resume = vi.spyOn(entry.view, 'resume');
  f.manager.resume(entry.scope);
  expect(resume).not.toHaveBeenCalled();
  context.isCurrent = () => true;
  expect(f.manager.acquire(f.anchor(), preview, f.context())).toBe(entry);
  f.manager.reconcileScopes(new Set());
  expect(f.manager.entries).not.toContain(entry);
  expect(entry.view.isConnected).toBe(false);
});

test('history disposal keeps only UI numbering so the same target returns with its original ordinal', async () => {
  const f = fixture(),
    anchor = f.anchor(),
    preview = f.preview();
  const entry = f.manager.acquire(anchor, preview, f.context())!;
  f.manager.pin(entry);
  f.manager.unpin(entry);
  anchor.remove();
  f.manager.release(anchor, entry);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(entry.view.isConnected).toBe(false);
  f.manager.acquire(f.anchor(), f.preview('mcp-app-two'), f.context());
  const returned = f.manager.acquire(f.anchor(), preview, f.context())!;
  expect(returned).not.toBe(entry);
  expect(returned.ordinal).toBe(entry.ordinal);
});

test('deleting an initialized conversation scope disposes its retained reference', () => {
  const f = fixture();
  const entry = f.manager.acquire(f.anchor(), f.preview(), f.context())!;
  f.manager.pin(entry);
  f.manager.reconcileScopes(new Set(['another-conversation']));
  expect(f.manager.entries).toHaveLength(0);
  expect(entry.view.isConnected).toBe(false);
});
