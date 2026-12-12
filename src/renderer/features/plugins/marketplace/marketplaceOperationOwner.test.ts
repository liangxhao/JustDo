import { PluginKind } from '@shared/plugins/marketplace';
import { afterEach, expect, test, vi } from 'vitest';

import { getMarketplaceOperationOwner } from './marketplaceOperationOwner';

vi.mock('@/services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

afterEach(() => vi.useRealTimers());

test('isolates operation locks by bridge and plugin kind', () => {
  const bridge = {};
  const skill = getMarketplaceOperationOwner(bridge, PluginKind.SKILL);
  skill.locks.add('writer');
  expect(getMarketplaceOperationOwner(bridge, PluginKind.SKILL).locks.has('writer')).toBe(true);
  expect(getMarketplaceOperationOwner(bridge, PluginKind.MCP).locks.size).toBe(0);
  expect(getMarketplaceOperationOwner({}, PluginKind.SKILL).locks.size).toBe(0);
});

test('permits reinstall after removal even while the last update awaits confirmation', () => {
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  owner.update(() => ({ writer: { committed: true, version: '2' } }));
  owner.reconcile(new Set());
  expect(owner.snapshot().writer.committed).toBe(true);
  owner.reconcile(new Set(['writer']));
  owner.begin('writer', 'Writer');
  owner.update(current => ({ ...current, writer: { committed: true, version: '3' } }));
  owner.reconcile(new Set());
  expect(owner.snapshot().writer).toBeUndefined();
});

test('bounds settled feedback without evicting an active mutation', () => {
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  owner.update(() => ({ active: { busy: true } }));
  for (let index = 0; index < 110; index++)
    owner.update(current => ({ ...current, [index]: { failed: true } }));
  expect(Object.keys(owner.snapshot())).toHaveLength(101);
  expect(owner.snapshot().active.busy).toBe(true);
});

test.each([false, true])(
  'never retires an unconfirmed native mutation when trimming feedback or rereading inventory (committed: %s)',
  committed => {
    const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
    owner.update(() => ({ unknown: { unconfirmed: true, committed, version: '2' } }));
    for (let index = 0; index < 110; index++)
      owner.update(current => ({ ...current, [index]: { failed: true } }));
    owner.reconcile(new Set(['unknown']));
    owner.reconcile(new Set());
    expect(owner.snapshot().unknown).toMatchObject({ unconfirmed: true, version: '2' });
    expect(Object.keys(owner.snapshot())).toHaveLength(101);
  },
);

test('defers refresh until a current view can reconcile a completed mutation', async () => {
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  await owner.refresh('writer');
  const refresh = vi.fn(async () => undefined);
  const detach = owner.attachRefresh(refresh);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  detach();
  const next = vi.fn(async () => undefined);
  owner.attachRefresh(next);
  expect(next).not.toHaveBeenCalled();
});

test('keeps refresh failures actionable when completion happened while no view was mounted', async () => {
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  owner.update(() => ({ writer: { committed: true } }));
  await owner.refresh('writer');
  owner.attachRefresh(async () => {
    throw new Error('offline');
  });
  await vi.waitFor(() =>
    expect(owner.snapshot().writer.warning).toBe('marketplaceRefreshAfterInstallFailed'),
  );
});

test('dismisses confirmed success after three seconds without clearing the committed version', () => {
  vi.useFakeTimers();
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  owner.update(() => ({ writer: { committed: true, version: '2', message: 'Installed' } }));
  vi.advanceTimersByTime(2999);
  expect(owner.snapshot().writer.message).toBe('Installed');
  vi.advanceTimersByTime(1);
  expect(owner.snapshot().writer.message).toBeUndefined();
  expect(owner.snapshot().writer).toMatchObject({ committed: true, version: '2' });
});

test('keeps the success dismissal timer across navigation and slow inventory refresh', async () => {
  vi.useFakeTimers();
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  let finish!: () => void;
  const detach = owner.attachRefresh(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  owner.update(() => ({ writer: { committed: true, message: 'Installed' } }));
  owner.reconcile(new Set(['writer']));
  const refresh = owner.refresh('writer');
  detach();
  vi.advanceTimersByTime(2999);
  expect(owner.snapshot().writer.message).toBe('Installed');
  vi.advanceTimersByTime(1);
  expect(owner.snapshot().writer.message).toBeUndefined();

  finish();
  await refresh;
  const current = vi.fn(async () => undefined);
  owner.attachRefresh(current);
  expect(current).toHaveBeenCalledOnce();
  expect(owner.snapshot().writer.committed).toBe(true);
});

test('a late refresh failure belongs to its original marketplace operation', async () => {
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  const previous = Promise.withResolvers<void>();
  const current = Promise.withResolvers<void>();
  owner.attachRefresh(vi.fn()
    .mockReturnValueOnce(previous.promise)
    .mockReturnValueOnce(current.promise));

  owner.begin('writer', 'Writer');
  const earlierRefresh = owner.refresh('writer').catch(() => undefined);
  const earlierInventory = owner.snapshotPendingInventory();
  owner.begin('writer', 'Writer');
  const nextRefresh = owner.refresh('writer').catch(() => undefined);
  owner.completeInventoryRefresh(earlierInventory);
  previous.reject(new Error('Earlier read failed'));
  await earlierRefresh;
  expect(owner.snapshot().writer.warning).toBeUndefined();

  current.reject(new Error('New read failed'));
  await nextRefresh;
  expect(owner.snapshot().writer.warning).toBe('marketplaceRefreshAfterInstallFailed');
});

test.each([
  { busy: true },
  { failed: true },
])('retains actionable feedback beyond the success timeout: %o', extra => {
  vi.useFakeTimers();
  const owner = getMarketplaceOperationOwner({}, PluginKind.SKILL);
  owner.update(() => ({ writer: { committed: true, message: 'Installed', ...extra } }));
  owner.reconcile(new Set(['writer']));
  vi.advanceTimersByTime(5000);
  expect(owner.snapshot().writer.message).toBe('Installed');
});
