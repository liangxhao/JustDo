import { chromeApi } from './chromeApi.js';
import { withChromeDocument } from './chromeDocument.js';
import { chromeAddress, type ChromeDocument } from './contract.js';
import type { createTabAccess } from './tabAccess.js';

type TabAccess = ReturnType<typeof createTabAccess>;
type Epoch = ReturnType<TabAccess['capture']>;
type ImageFormat = 'png' | 'jpeg';
type Check = () => void;
type PageAction = (grant: string, command: unknown) => unknown;
type PointerPosition = { error?: string; pointerToken?: string; point?: { x: number; y: number } };
type PanelContext = {
  tabId: number;
  assertGrantedDocument(): Promise<string>;
  assertCurrent: Check;
};

async function getDocument(tabId: number, url: string): Promise<ChromeDocument> {
  const frame = await chromeApi.webNavigation.getFrame({ tabId, frameId: 0 });
  if (!frame || frame.errorOccurred || frame.documentLifecycle !== 'active' ||
      !chromeAddress(url) || frame.url !== url) throw new Error('The Chrome document changed.');
  return { grant: crypto.randomUUID(), document: frame.documentId, url, title: '' };
}

export function createSidePanelDocumentAccess(access: TabAccess, relayIdentity: () => WebSocket | undefined) {
  const revoke = (tabId: number) => { void access.pause(tabId, false).catch(() => {}); };

  async function withPanelDocument<T>(options: PanelContext,
    operation: (document: Parameters<Parameters<typeof withChromeDocument<T>>[4]>[0]) => Promise<T>) {
    const { tabId, assertGrantedDocument, assertCurrent } = options;
    const original = await getDocument(tabId, await assertGrantedDocument());
    const check = async () => {
      assertCurrent();
      const url = await assertGrantedDocument();
      const frame = await chromeApi.webNavigation.getFrame({ tabId, frameId: 0 });
      assertCurrent();
      if (url !== original.url || frame?.documentId !== original.document)
        throw new Error('The Chrome document changed.');
    };
    return withChromeDocument(tabId, original, check, () => revoke(tabId), operation);
  }

  async function reserve(tabId: number, epoch: Epoch, assertCurrent: Check) {
    const relay = relayIdentity();
    if (!relay) throw new Error('The Chrome connection is unavailable.');
    const { page } = await access.sharedDocument(tabId, epoch);
    const check = async () => {
      assertCurrent();
      if (relay !== relayIdentity()) throw new Error('The Chrome connection changed.');
      await access.requirePage(page);
      assertCurrent();
    };
    await check();
    return {
      url: page.url,
      screenshot: async (format: ImageFormat, assertOperation: Check, beforeCapture?: () => Promise<void>) =>
        withChromeDocument(tabId, page, async () => { assertOperation(); await check(); }, () => revoke(tabId), async document => {
          await beforeCapture?.();
          return { type: 'image', ...await document.screenshot(format) };
        }),
      execute: async (action: PageAction, grant: string, command: { kind?: string }, callbacks: {
        assertOperationCurrent: Check;
        assertResultCurrent: Check;
        beforeDispatch?: () => Promise<void>;
        onDispatch?: Check;
      }) => {
        const { assertOperationCurrent, assertResultCurrent, beforeDispatch, onDispatch } = callbacks;
        const checkOperation = async () => { assertOperationCurrent(); await check(); };
        const fixed = (value: unknown) => "(" + action.toString() + ")(" + JSON.stringify(grant) + "," + JSON.stringify(value) + ")";
        return withChromeDocument(tabId, page, checkOperation, () => revoke(tabId), async document => {
          await beforeDispatch?.();
          if (command.kind !== 'click') return document.fixedExpression(fixed(command), onDispatch);
          const prepared = await document.fixedExpression(fixed({ ...command, preparePointer: true })) as PointerPosition | undefined;
          if (prepared?.error) return prepared;
          if (!prepared?.pointerToken) throw new Error('Chrome could not locate the control.');
          const confirmed = await document.fixedExpression(fixed({ action: 'act', kind: 'click', pointerToken: prepared.pointerToken })) as PointerPosition | undefined;
          if (confirmed?.error) return confirmed;
          const { x, y } = confirmed?.point ?? {};
          if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y))
            throw new Error('Chrome could not locate the control.');
          await beforeDispatch?.();
          await document.pointerClick(x, y, onDispatch ?? (() => {}));
          assertResultCurrent();
          return { clicked: true, trustedInput: true };
        });
      },
    };
  }

  return {
    ready: access.ready,
    policy: {
      capture: access.capture,
      epochIsCurrent: access.epochIsCurrent,
      isDenied: access.isDenied,
      requireTab: async (tabId: number, epoch: Epoch) => (await access.sharedDocument(tabId, epoch)).tab,
      listAccessibleTabs: access.listAccessibleTabs,
      get discoveryRevision() { return access.discoveryRevision; },
      createTask: async (...args: Parameters<TabAccess['open']>) =>
        (await access.requirePage(await access.open(...args))).tab,
      releaseTask: access.release,
    },
    desktopDocuments: {
      reserve,
      isRelayConnected: () => !!relayIdentity(),
      screenshotSidePanel: async (options: PanelContext & { format: ImageFormat }) =>
        withPanelDocument(options, async document => ({
          type: 'image',
          ...await document.screenshot(options.format),
        })),
      clickSidePanel: async (options: PanelContext & { onDispatch: Check; assertResultCurrent: Check },
        prepare: () => Promise<PointerPosition>, confirm: (pointerToken: string) => Promise<PointerPosition>) =>
        withPanelDocument(options, async document => {
          const prepared = await prepare();
          if (prepared?.error) return prepared;
          if (!prepared?.pointerToken) throw new Error('Chrome could not locate the control.');
          const confirmed = await confirm(prepared.pointerToken);
          if (confirmed?.error) return confirmed;
          const { x, y } = confirmed?.point ?? {};
          if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y))
            throw new Error('Chrome could not locate the control.');
          await document.pointerClick(x, y, options.onDispatch);
          options.assertResultCurrent();
          return { clicked: true, trustedInput: true };
        }),
    },
  };
}
