import { afterEach, expect, test, vi } from 'vitest';

import { createDesktopBrowserAuthority } from '../conversation-overlay/modules/desktop-browser-authority.js';
import { createBrowserActionBroker } from '../conversation-overlay/modules/sidepanel-browser-background.js';
import {
  BROWSER_ACTION_REQUEST,
  BROWSER_CLAIM_REQUEST,
} from '../conversation-overlay/modules/sidepanel-browser-client.js';

const tabUpdates = () => ({
  addListener: vi.fn<(listener: (tabId: number, change: object, tab: object) => void) => void>(),
  removeListener: vi.fn(),
});
const tabRemovals = () => ({ addListener: vi.fn(), removeListener: vi.fn() });

afterEach(() => vi.useRealTimers());

test('opens a different website in an authorized new desktop Chrome tab and directs input only to that tab', async () => {
  const shared = { id: 42, windowId: 5, url: 'https://shared.test/form' };
  const created = { id: 43, windowId: 5, url: 'https://requested.test/form' };
  const getTab = vi.fn().mockResolvedValue(created);
  const createTab = vi.fn(async (_request, { handoff }) => handoff({ tabId: created.id }));
  const attach = vi.fn();
  const reserve = vi.fn(async target => target);
  const execute = vi.fn(async (target, command) => ({
    ok: true,
    result: command.action === 'tabs'
      ? { tabs: [{ targetId: target.targetId, url: created.url, title: 'Test form' }] }
      : { targetId: target.targetId, typed: true },
  }));
  const desktop = createDesktopBrowserAuthority({
    chromeApi: { tabs: { get: getTab, onUpdated: tabUpdates(), onRemoved: tabRemovals() } } as unknown as typeof chrome,
    policy: { discoveryRevision: 1, listAccessibleTabs: async () => [shared], createTab, capture: () => ({}) },
    broker: { reserve, execute },
    getRelayGeneration: () => 'connected',
    getRelayOwner: () => ({ isCurrent: () => true, attach }),
  });
  const signal = new AbortController().signal;
  const { grant } = await desktop.request({ method: BROWSER_CLAIM_REQUEST, params: { threadId: 'thread' } }, signal);
  const action = (command: object) => desktop.request({
    method: BROWSER_ACTION_REQUEST, params: { threadId: 'thread', grant, command },
  }, signal);

  const opened = await action({ action: 'open', targetUrl: created.url });
  expect(opened).toMatchObject({ ok: true, result: { url: created.url, targetId: expect.any(String) } });
  expect(createTab).toHaveBeenCalledExactlyOnceWith({ url: created.url }, expect.objectContaining({ attachDebugger: attach }));
  expect(reserve).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ tabId: created.id, targetId: opened.result.targetId }), expect.any(Function),
  );

  const input = { action: 'act', request: { kind: 'type', text: 'name', ref: 'e1', targetId: opened.result.targetId } };
  await expect(action(input)).resolves.toMatchObject({ ok: true, result: { typed: true } });
  expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ tabId: created.id }), input, expect.any(Function));
});

test('reads a navigated task tab with fresh references only while tab access is continuous', async () => {
  const tab = { id: 43, windowId: 5, url: 'https://requested.test/form' };
  const current = { tabRevision: 1, documentRevision: 1 };
  const policy = {
    listAccessibleTabs: async () => [],
    createTab: async (_request: unknown, { handoff }: { handoff: (tab: { tabId: number }) => void }) =>
      handoff({ tabId: tab.id }),
    capture: () => ({ ...current }),
    epochIsCurrent: (_id: number, epoch: typeof current) =>
      epoch.tabRevision === current.tabRevision && epoch.documentRevision === current.documentRevision,
    requireTab: async () => tab,
  };
  const execute = vi.fn(async () => ({ text: 'Submitted' }));
  const desktopDocuments = { reserve: vi.fn(async () => ({ url: tab.url, execute })) };
  const chromeApi = {
    tabs: { get: async () => tab, onUpdated: tabUpdates(), onRemoved: tabRemovals() },
  } as unknown as typeof chrome;
  const desktop = createDesktopBrowserAuthority({
    chromeApi, policy,
    broker: createBrowserActionBroker({ chromeApi, accessReady: Promise.resolve(), policy, desktopDocuments }),
    getRelayGeneration: () => 'connected',
    getRelayOwner: () => ({ isCurrent: () => true, attach: vi.fn() }),
  });
  const signal = new AbortController().signal;
  const { grant } = await desktop.request({ method: BROWSER_CLAIM_REQUEST, params: { threadId: 'thread' } }, signal);
  const action = (command: object) => desktop.request({
    method: BROWSER_ACTION_REQUEST, params: { threadId: 'thread', grant, command },
  }, signal);
  const { result: { targetId } } = await action({ action: 'open', url: tab.url });
  tab.url = 'https://requested.test/done';
  current.documentRevision++;
  await expect(action({ action: 'act', request: { kind: 'click', ref: 'e1', targetId } }))
    .resolves.toMatchObject({ ok: false });
  expect(execute).not.toHaveBeenCalled();
  await expect(action({ action: 'text', targetId }))
    .resolves.toMatchObject({ ok: true, result: { targetId, text: 'Submitted' } });
  await expect(action({ action: 'tabs' }))
    .resolves.toMatchObject({ ok: true, result: { tabs: [{ targetId, url: tab.url }] } });

  current.tabRevision++;
  current.documentRevision++;
  await expect(action({ action: 'snapshot', targetId })).resolves.toMatchObject({ ok: false });
  expect(desktopDocuments.reserve).toHaveBeenCalledTimes(2);
});

test.each(['commit', 'cancel'])('waits for the created Chrome tab by event until %s', async outcome => {
  vi.useFakeTimers();
  const created = { id: 43, windowId: 5, url: 'https://requested.test/form' };
  const tabs = {
    get: vi.fn().mockResolvedValue({ ...created, url: 'about:blank', pendingUrl: created.url }),
    onUpdated: tabUpdates(),
    onRemoved: tabRemovals(),
  };
  const reserve = vi.fn(async target => target);
  const desktop = createDesktopBrowserAuthority({
    chromeApi: { tabs } as unknown as typeof chrome,
    policy: {
      discoveryRevision: 1,
      listAccessibleTabs: async () => [],
      createTab: async (_request, { handoff }) => handoff({ tabId: created.id }),
    },
    broker: {
      reserve,
      execute: async (target, _command) => ({ ok: true, result: { tabs: [{ targetId: target.targetId }] } }),
    },
    getRelayGeneration: () => 'connected',
    getRelayOwner: () => ({ isCurrent: () => true, attach: vi.fn() }),
  });
  const controller = new AbortController();
  const { grant } = await desktop.request({
    method: BROWSER_CLAIM_REQUEST, params: { threadId: 'thread' },
  }, controller.signal);
  const opened = desktop.request({
    method: BROWSER_ACTION_REQUEST,
    params: { threadId: 'thread', grant, command: { action: 'open', url: created.url } },
  }, controller.signal);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(tabs.get).toHaveBeenCalledExactlyOnceWith(created.id);
  const update = tabs.onUpdated.addListener.mock.calls[0][0];
  update(42, { url: created.url }, { ...created, id: 42 });
  expect(reserve).not.toHaveBeenCalled();

  if (outcome === 'commit') {
    update(created.id, { url: created.url }, created);
    await expect(opened).resolves.toMatchObject({ ok: true });
    expect(reserve).toHaveBeenCalledOnce();
  } else {
    controller.abort();
    await expect(opened).resolves.toMatchObject({ ok: false, error: expect.stringContaining('cancelled') });
    expect(reserve).not.toHaveBeenCalled();
  }
  expect(tabs.onUpdated.removeListener).toHaveBeenCalledExactlyOnceWith(update);
  expect(tabs.onRemoved.removeListener).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
