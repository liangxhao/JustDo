import { describe, expect, test, vi } from 'vitest';

import type { TextFilePreview } from './FilePreviewDrawer';
import {
  closeCurrentFilePreview,
  isCurrentFilePreviewRequest,
  isFilePreviewWithinPath,
  runGuardedFilePreviewNavigation,
} from './filePreviewNavigation';

test('matches only the moved file or its descendants, including Windows paths', () => {
  expect(isFilePreviewWithinPath('C:\\Work\\src\\a.txt', 'c:/work/src')).toBe(true);
  expect(isFilePreviewWithinPath('C:/work/src', 'C:\\work\\src')).toBe(true);
  expect(isFilePreviewWithinPath('C:/work/src-other/a.txt', 'C:/work/src')).toBe(false);
  expect(isFilePreviewWithinPath('/work/Src/a.txt', '/work/src')).toBe(false);
  expect(isFilePreviewWithinPath('\\\\server\\share\\src\\a.txt', '//SERVER/share/src')).toBe(true);
});

test('a queued file close leaves a replacement editor at the same path open', async () => {
  const saving: TextFilePreview = { filePath: 'first.md', content: '', editToken: 'first', version: '1' };
  const queued: TextFilePreview = { ...saving, filePath: 'second.md', editToken: 'second' };
  const reopened: TextFilePreview = { ...queued, editToken: 'reopened' };
  const save = Promise.withResolvers<boolean>();
  const confirmQueued = vi.fn().mockResolvedValue(true);
  let openPreviews = [saving, queued];
  const closePreview = (preview: TextFilePreview, confirm: () => Promise<boolean>) =>
    closeCurrentFilePreview(preview, () => openPreviews, confirm, () => {
      openPreviews = openPreviews.filter(opened => opened !== preview);
    });
  const cleanup = closePreview(saving, () => save.promise).then(() => closePreview(queued, confirmQueued));

  openPreviews = [saving, reopened];
  save.resolve(true);

  await expect(cleanup).resolves.toBe(false);
  expect(openPreviews).toEqual([reopened]);
  expect(confirmQueued).not.toHaveBeenCalled();
});

test('confirmation does not close a file reopened while awaiting approval', async () => {
  const preview: TextFilePreview = { filePath: 'notes.md', content: '', editToken: 'original', version: '1' };
  const save = Promise.withResolvers<boolean>();
  const remove = vi.fn();
  let openPreviews = [preview];

  const cleanup = closeCurrentFilePreview(preview, () => openPreviews, () => save.promise, remove);
  openPreviews = [{ ...preview, editToken: 'replacement' }];
  save.resolve(true);

  await expect(cleanup).resolves.toBe(false);
  expect(remove).not.toHaveBeenCalled();
});

describe('runGuardedFilePreviewNavigation', () => {
  test('does not navigate when the user cancels the pending file transition', async () => {
    const navigate = vi.fn();

    const result = await runGuardedFilePreviewNavigation(async () => false, navigate);

    expect(result).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  test('waits for the transition before navigating', async () => {
    const order: string[] = [];

    const result = await runGuardedFilePreviewNavigation(
      async () => {
        order.push('transition');
        return true;
      },
      () => {
        order.push('navigate');
      },
    );

    expect(result).toBe(true);
    expect(order).toEqual(['transition', 'navigate']);
  });

  test('passes tab-preservation options to the transition guard', async () => {
    const requestTransition = vi.fn().mockResolvedValue(true);
    const navigate = vi.fn();

    await runGuardedFilePreviewNavigation(requestTransition, navigate, { preserveTabs: true });

    expect(requestTransition).toHaveBeenCalledWith({ preserveTabs: true });
    expect(navigate).toHaveBeenCalledOnce();
  });

  test('does not change assistant or project when a dirty-file transition is cancelled', async () => {
    const prepare = vi.fn().mockResolvedValue(true);
    const navigate = vi.fn();
    expect(
      await runGuardedFilePreviewNavigation(
        async () => false,
        navigate,
        { preserveTabs: true },
        prepare,
      ),
    ).toBe(false);
    expect(prepare).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  test('prepares the new conversation only after approval and before navigating', async () => {
    const steps: string[] = [];
    expect(
      await runGuardedFilePreviewNavigation(
        async () => {
          steps.push('guard');
          return true;
        },
        () => {
          steps.push('navigate');
        },
        { preserveTabs: true },
        async () => {
          steps.push('prepare');
          return true;
        },
      ),
    ).toBe(true);
    expect(steps).toEqual(['guard', 'prepare', 'navigate']);
  });

  test('keeps the current conversation when preparation becomes stale or fails', async () => {
    const navigate = vi.fn();
    expect(
      await runGuardedFilePreviewNavigation(
        async () => true,
        navigate,
        undefined,
        async () => false,
      ),
    ).toBe(false);
    await expect(
      runGuardedFilePreviewNavigation(
        async () => true,
        navigate,
        undefined,
        async () => {
          throw new Error('failed');
        },
      ),
    ).rejects.toThrow('failed');
    expect(navigate).not.toHaveBeenCalled();
  });

  test('accepts only the latest request from the active session', () => {
    expect(isCurrentFilePreviewRequest(3, 3, 'session-a', 'session-a')).toBe(true);
    expect(isCurrentFilePreviewRequest(2, 3, 'session-a', 'session-a')).toBe(false);
    expect(isCurrentFilePreviewRequest(3, 3, 'session-a', 'session-b')).toBe(false);
  });
});
