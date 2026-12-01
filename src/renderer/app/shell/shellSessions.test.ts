import { expect, it, vi } from 'vitest';

import { coworkService } from '@/features/cowork/coworkService';

import { loadShellSession } from './shellSessions';

const workspaceSelected = vi.hoisted(() => vi.fn());

vi.mock('@/features/cowork/coworkService', () => ({ coworkService: { loadSession: vi.fn() } }));
vi.mock('@/features/plugins/app/runtime', () => ({
  appBrowserRegistry: {
    sessionNavigation: () => ({
      sessionId: 'anchor',
      isCurrent: () => true,
      selected: workspaceSelected,
    }),
  },
}));
vi.mock('@/store', () => ({
  store: { getState: () => ({ cowork: { currentSession: { id: 'anchor' } } }) },
}));

it('commits the authorized shell and workspace selection before delayed metadata settles', async () => {
  let rejectMetadata!: (reason: Error) => void;
  const metadata = new Promise<never>((_, reject) => {
    rejectMetadata = reject;
  });
  vi.mocked(coworkService.loadSession).mockImplementation(async (_sessionId, options) => {
    if (options?.canSelect?.() === false) return null;
    options?.onSelected?.();
    return metadata;
  });
  let current = true;
  const navigate = vi.fn(() => {
    current = false;
  });
  const selection = loadShellSession('search-result', () => current, navigate);

  expect(navigate).toHaveBeenCalledExactlyOnceWith('anchor');
  expect(workspaceSelected).toHaveBeenCalledOnce();
  rejectMetadata(new Error('Remote status unavailable'));
  await expect(selection).resolves.toBe('anchor');
  expect(navigate).toHaveBeenCalledOnce();
});
