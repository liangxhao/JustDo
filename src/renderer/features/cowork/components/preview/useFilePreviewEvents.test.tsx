/** @vitest-environment jsdom */
import type { FilePreviewReadResult } from '@shared/preview/filePreview';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

import { FilePreviewOrigin } from '@/libs/openclaw-chat/message-actions';

import { WORKSPACE_FILES_DISPLAY_TAB_ID } from '../display/tabs/displayTabIds';
import { useSessionDisplayState } from '../display/tabs/useSessionDisplayState';
import type { OpenMcpAppFile } from '../mcpApps/fileApps';
import { openManagedFilePreview, openResourceFilePreview } from './filePreviewNavigation';
import { IMAGE_PREVIEW_EVENT } from './imageFilePreview';
import { useFilePreviewEvents } from './useFilePreviewEvents';

const fileDisplayTabId = (path: string) => `file:${path.replace(/\\/g, '/')}`;
const imageSource = 'data:image/png;base64,AA==';

function usePreviewHarness(
  openAppFile?: OpenMcpAppFile,
  focusLocalAppFile?: (filePath: string, handlerId?: string) => boolean,
) {
  const currentSessionIdRef = useRef<string | null>('session-a');
  const navigationScope = useRef({});
  const filePreviewRequestIdRef = useRef(0);
  const { state, setters, trackResourcePreview } = useSessionDisplayState('session-a', 520);
  const { filePreviews, unsupportedFilePreviews } = state;
  const {
    setFilePreviews,
    setUnsupportedFilePreviews,
    setPreferredDisplayTabId,
    setIsDisplayPanelOpen,
    setIsWorkspaceFilesOpen,
  } = setters;
  const filePreviewsRef = useRef(filePreviews);
  const unsupportedFilePreviewsRef = useRef(unsupportedFilePreviews);
  filePreviewsRef.current = filePreviews;
  unsupportedFilePreviewsRef.current = unsupportedFilePreviews;
  const actions = useFilePreviewEvents({
    openAppFile,
    focusLocalAppFile,
    trackResourcePreview,
    currentSessionIdRef,
    filePreviewRequestIdRef,
    filePreviewsRef,
    unsupportedFilePreviewsRef,
    fileDisplayTabId,
    setFilePreviews,
    setUnsupportedFilePreviews,
    setPreferredDisplayTabId,
    setIsDisplayPanelOpen,
    setIsWorkspaceFilesOpen,
  });
  return {
    ...actions,
    ...state,
    closeFiles: () => setters.setFilePreviews([]),
    captureNavigationScope: () => {
      const scope = navigationScope.current;
      return () => scope === navigationScope.current;
    },
    switchSession: (sessionId = 'session-b') => {
      if (currentSessionIdRef.current !== sessionId) navigationScope.current = {};
      currentSessionIdRef.current = sessionId;
    },
    openFiles: () => {
      setters.setIsWorkspaceFilesTabOpen(true);
      setIsWorkspaceFilesOpen(true);
      setPreferredDisplayTabId(WORKSPACE_FILES_DISPLAY_TAB_ID);
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('managed originals fall back to the normal editable preview without claiming a workspace', async () => {
  const filePath = 'E:/plugin-data/files/source/notes.md';
  const plainPreview = { success: true, filePath, content: '# Edited outside', editToken: 'edit', version: 'v2' };
  const readPreviewFile = vi.fn().mockResolvedValue(plainPreview);
  const openAppFile = vi.fn().mockResolvedValue(false);
  const focusLocalAppFile = vi.fn().mockReturnValue(true);
  vi.stubGlobal('electron', { shell: { readPreviewFile, revokePreviewFileEdit: vi.fn().mockResolvedValue({}) } });
  const owner = renderHook(() => usePreviewHarness(openAppFile, focusLocalAppFile));
  const managed = { filePath, name: 'notes.md', cwd: 'E:/plugin-data/files/source', requestId: 'request', takeWorkspace: vi.fn() };
  await act(async () => expect(await openManagedFilePreview({
    filePath, managed, sessionId: 'session-a', isCurrent: () => true,
  })).toBe(true));
  expect(openAppFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath, managed }));
  expect(focusLocalAppFile).not.toHaveBeenCalled();
  expect(readPreviewFile).toHaveBeenCalledExactlyOnceWith(filePath, undefined);
  expect(managed.takeWorkspace).not.toHaveBeenCalled();
  expect(owner.result.current.filePreviews).toEqual([{ filePath, content: plainPreview.content, editToken: 'edit', version: 'v2' }]);
});

test('an archived text resource opens in the owning sidebar without a disk copy and is released with its tab', async () => {
  const filePath = 'mcp-resource://cache-id/archive.txt';
  const readPreviewFile = vi.fn();
  const releaseResourcePreview = vi.fn().mockResolvedValue({ success: true, value: null });
  const revokePreviewFileEdit = vi.fn().mockResolvedValue({ success: true });
  const openAppFile = vi.fn();
  vi.stubGlobal('electron', {
    shell: { readPreviewFile, revokePreviewFileEdit },
    mcpApps: { releaseResourcePreview },
  });
  const owner = renderHook(() => usePreviewHarness(openAppFile));
  const request = {
    preview: {
      kind: 'text' as const,
      filePath,
      content: 'archive',
      version: '1',
      resourcePreview: { id: 'cache-id', name: 'archive.txt' },
    },
    sessionId: 'session-a',
    isCurrent: () => true,
  };
  await expect(openResourceFilePreview({ ...request, sessionId: 'unrelated' })).resolves.toBe(
    false,
  );
  expect(readPreviewFile).not.toHaveBeenCalled();
  await act(async () => expect(await openResourceFilePreview(request)).toBe(true));
  expect(owner.result.current.preferredDisplayTabId).toEqual(fileDisplayTabId(filePath));
  expect(owner.result.current.filePreviews).toMatchObject([
    { filePath, resourcePreviewId: 'cache-id' },
  ]);
  expect(readPreviewFile).not.toHaveBeenCalled();
  expect(revokePreviewFileEdit).not.toHaveBeenCalled();
  expect(openAppFile).not.toHaveBeenCalled();
  expect(releaseResourcePreview).not.toHaveBeenCalled();
  act(() => owner.result.current.closeFiles());
  expect(releaseResourcePreview).toHaveBeenCalledExactlyOnceWith('cache-id');
});

test('a direct message file action updates only its owning workspace', async () => {
  const filePath = 'E:/output/Quarterly report.md';
  const readPreviewFile = vi.fn().mockResolvedValue({
    success: true,
    filePath,
    content: 'report',
    editToken: 'grant',
    version: '1',
  });
  vi.stubGlobal('electron', { shell: { readPreviewFile } });
  const owner = renderHook(usePreviewHarness);
  const other = renderHook(usePreviewHarness);
  act(() => owner.result.current.openFiles());
  await act(async () =>
    owner.result.current.openFilePreview({
      filePath,
      isCurrent: owner.result.current.captureNavigationScope(),
    }),
  );
  expect(readPreviewFile).toHaveBeenCalledExactlyOnceWith(filePath, undefined);
  expect(owner.result.current.filePreviews).toHaveLength(1);
  expect(owner.result.current.isWorkspaceFilesOpen).toBe(true);
  expect(other.result.current.filePreviews).toEqual([]);
});

test('a discovered file app handles a spreadsheet before the text preview reads it', async () => {
  const readPreviewFile = vi.fn();
  const openAppFile = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('electron', { shell: { readPreviewFile } });
  const { result } = renderHook(() => usePreviewHarness(openAppFile));
  await act(async () =>
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', { detail: { filePath: 'E:/预算.xlsx' } }),
    ),
  );
  expect(openAppFile).toHaveBeenCalledWith({
    filePath: 'E:/预算.xlsx',
    isCurrent: expect.any(Function),
  });
  expect(readPreviewFile).not.toHaveBeenCalled();
  expect(result.current.unsupportedFilePreviews).toEqual([]);
});

test('message and tree file navigation can refocus a local editor without querying the Gateway', async () => {
  const filePath = 'E:/workspace/diagram.drawio';
  const handlerId = 'drawio-file';
  const readPreviewFile = vi.fn();
  const openAppFile = vi.fn().mockRejectedValue(new Error('Gateway unavailable'));
  const focusLocalAppFile = vi.fn().mockReturnValue(true);
  vi.stubGlobal('electron', { shell: { readPreviewFile } });
  const { result } = renderHook(() => usePreviewHarness(openAppFile, focusLocalAppFile));

  await act(async () => expect(await result.current.openFilePreview({
    filePath, origin: FilePreviewOrigin.Message,
  })).toBe(true));
  await act(async () => window.dispatchEvent(new CustomEvent('cowork:preview-file', {
    detail: { filePath, appHandlerId: handlerId },
  })));
  expect(focusLocalAppFile.mock.calls).toEqual([[filePath, undefined], [filePath, handlerId]]);
  await expect(result.current.openFilePreview({ filePath, isCurrent: () => false })).resolves.toBe(false);
  expect(focusLocalAppFile).toHaveBeenCalledTimes(2);
  expect(openAppFile).not.toHaveBeenCalled();
  expect(readPreviewFile).not.toHaveBeenCalled();
});

test('explicit App choice bypasses an existing plain preview and does not fall back if unavailable', async () => {
  const filePath = 'E:/results.csv';
  const handlerId = 'chosen-entry';
  const readPreviewFile = vi.fn().mockResolvedValue({
    success: true,
    filePath,
    content: 'city,visits',
    editToken: 'grant',
    version: '1',
  });
  const openAppFile = vi.fn().mockResolvedValue(false);
  vi.stubGlobal('electron', { shell: { readPreviewFile } });
  const { result } = renderHook(() => usePreviewHarness(openAppFile));
  await act(async () => result.current.openFilePreview({ filePath }));
  expect(readPreviewFile).toHaveBeenCalledOnce();
  await act(async () => result.current.openFilePreview({ filePath, appHandlerId: handlerId }));
  expect(openAppFile).toHaveBeenLastCalledWith({
    filePath,
    handlerId,
    isCurrent: expect.any(Function),
  });
  expect(readPreviewFile).toHaveBeenCalledOnce();
});

test('a MEDIA document uses the system until a file app is available, while the tree keeps a preview tab', async () => {
  const filePath = 'E:/output/report.docx';
  const readPreviewFile = vi.fn().mockResolvedValue({ success: false, unsupportedType: true });
  const openPath = vi.fn().mockResolvedValue({ success: true });
  const openAppFile = vi.fn().mockResolvedValue(false);
  vi.stubGlobal('electron', { shell: { readPreviewFile, openPath } });
  const { result } = renderHook(() => usePreviewHarness(openAppFile));
  const clickMedia = () =>
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', {
        detail: { filePath, origin: FilePreviewOrigin.Message },
      }),
    );

  await act(async () => clickMedia());
  expect(openPath).toHaveBeenCalledExactlyOnceWith(filePath, undefined);
  expect(result.current.unsupportedFilePreviews).toEqual([]);
  expect(result.current.isDisplayPanelOpen).toBe(false);

  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', {
        detail: { filePath, keepWorkspaceFilesOpen: true },
      }),
    );
  });
  expect(result.current.unsupportedFilePreviews).toEqual([filePath]);
  expect(result.current.preferredDisplayTabId).toBe(fileDisplayTabId(filePath));
  expect(openPath).toHaveBeenCalledOnce();

  openAppFile.mockResolvedValue(true);
  await act(async () => clickMedia());
  expect(openAppFile).toHaveBeenNthCalledWith(3, { filePath, isCurrent: expect.any(Function) });
  expect(readPreviewFile).toHaveBeenCalledTimes(2);
  expect(openPath).toHaveBeenCalledOnce();
});

test('reuses the encoding notice tab and leaves system opening to the user', async () => {
  const preview = { kind: 'unsupported-encoding', filePath: 'E:/legacy.txt' };
  const readPreviewFile = vi.fn().mockResolvedValue({ success: true, ...preview });
  const openPath = vi.fn();
  vi.stubGlobal('electron', { shell: { readPreviewFile, openPath } });
  const { result } = renderHook(() => usePreviewHarness());

  for (const origin of [FilePreviewOrigin.Summary, undefined]) {
    await act(async () => result.current.openFilePreview({
      filePath: preview.filePath, origin,
    }));
  }

  expect(result.current.filePreviews).toEqual([preview]);
  expect(readPreviewFile).toHaveBeenCalledOnce();
  expect(openPath).not.toHaveBeenCalled();
});

test.each([
  ['tree', 'pdf'],
  ['message', 'pdf'],
  ['summary', 'pdf'],
  ['tree', 'audio'],
  ['message', 'video'],
])(
  'opens from %s as %s in the native sidebar, reuses its tab and preserves the file tree',
  async (entry, kind) => {
    const filePath = `E:/output/report.${kind === 'pdf' ? 'pdf' : kind === 'audio' ? 'mp3' : 'webm'}`;
    const preview = { kind, filePath, url: `file:///${filePath}` };
    const readPreviewFile = vi.fn().mockResolvedValue({ success: true, ...preview });
    const openPath = vi.fn();
    const openAppFile = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('electron', { shell: { readPreviewFile, openPath } });
    const { result } = renderHook(() => usePreviewHarness(openAppFile));
    act(() => result.current.openFiles());
    const openFile = () =>
      window.dispatchEvent(
        new CustomEvent('cowork:preview-file', {
          detail: {
            filePath,
            ...(entry === 'tree' ? { keepWorkspaceFilesOpen: true } : {}),
            ...(entry === 'message' ? { origin: FilePreviewOrigin.Message } : {}),
            ...(entry === 'summary' ? { origin: FilePreviewOrigin.Summary } : {}),
          },
        }),
      );
    await act(async () => {
      openFile();
    });
    expect(result.current.filePreviews).toEqual([preview]);
    expect(result.current.isWorkspaceFilesOpen).toBe(true);
    expect(result.current.preferredDisplayTabId).toBe(fileDisplayTabId(filePath));
    expect(result.current.unsupportedFilePreviews).toEqual([]);
    await act(async () => {
      openFile();
    });
    expect(result.current.filePreviews).toHaveLength(1);
    expect(readPreviewFile).toHaveBeenCalledTimes(1);
    expect(openPath).not.toHaveBeenCalled();
    expect(openAppFile).not.toHaveBeenCalled();
  },
);

test('ignores a PDF preparation result after switching sessions without revoking a nonexistent edit grant', async () => {
  let finish!: (value: FilePreviewReadResult) => void;
  const readPreviewFile = vi.fn(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const revokePreviewFileEdit = vi.fn();
  vi.stubGlobal('electron', { shell: { readPreviewFile, revokePreviewFileEdit } });
  const { result } = renderHook(usePreviewHarness);
  act(() => {
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', { detail: { filePath: 'E:/report.pdf' } }),
    );
    result.current.switchSession();
  });
  await act(async () =>
    finish({ success: true, kind: 'pdf', filePath: 'E:/report.pdf', url: 'file:///E:/report.pdf' }),
  );
  expect(result.current.filePreviews).toEqual([]);
  expect(revokePreviewFileEdit).not.toHaveBeenCalled();
});

test('switching session while the app opens cannot fall back into the new session', async () => {
  let finish!: (opened: boolean) => void;
  const openAppFile = vi.fn(
    (_request: Parameters<OpenMcpAppFile>[0]) =>
      new Promise<boolean>(resolve => {
        finish = resolve;
      }),
  );
  const readPreviewFile = vi.fn();
  vi.stubGlobal('electron', { shell: { readPreviewFile } });
  const { result } = renderHook(() => usePreviewHarness(openAppFile));
  act(() => {
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', { detail: { filePath: 'E:/预算.xlsx' } }),
    );
    result.current.switchSession();
  });
  expect(openAppFile.mock.calls[0][0].isCurrent()).toBe(false);
  await act(async () => finish(false));
  expect(readPreviewFile).not.toHaveBeenCalled();
});

test.each(['unsupported', 'too-large', 'existing-unsupported'])(
  'opens the original %s file with the system tool when requested by Summary',
  async kind => {
    const filePath = 'E:/output/report.docx';
    const readPreviewFile = vi
      .fn()
      .mockResolvedValue(
        kind === 'too-large'
          ? { success: false, tooLarge: true }
          : { success: false, unsupportedType: true },
      );
    const openPath = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('electron', { shell: { readPreviewFile, openPath } });
    const { result } = renderHook(usePreviewHarness);
    if (kind === 'existing-unsupported') {
      await act(async () => {
        window.dispatchEvent(new CustomEvent('cowork:preview-file', { detail: { filePath } }));
      });
      expect(result.current.unsupportedFilePreviews).toEqual([filePath]);
    }
    const previousTab = result.current.preferredDisplayTabId;
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('cowork:preview-file', {
          detail: { filePath, workingDirectory: 'E:/output', origin: FilePreviewOrigin.Summary },
        }),
      );
    });
    expect(openPath).toHaveBeenCalledWith(filePath, 'E:/output');
    expect(result.current.filePreviews).toEqual([]);
    expect(result.current.preferredDisplayTabId).toBe(previousTab);
    if (kind !== 'existing-unsupported') expect(result.current.unsupportedFilePreviews).toEqual([]);
  },
);

test('keeps a supported Summary file in the normal preview and never opens the system tool', async () => {
  const filePath = 'E:/output/report.md';
  const readPreviewFile = vi.fn().mockResolvedValue({
    success: true,
    filePath,
    content: 'report',
    editToken: 'grant',
    version: '1',
  });
  const openPath = vi.fn();
  vi.stubGlobal('electron', { shell: { readPreviewFile, openPath } });
  const { result } = renderHook(usePreviewHarness);
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', {
        detail: { filePath, origin: FilePreviewOrigin.Summary },
      }),
    );
  });
  expect(result.current.filePreviews).toHaveLength(1);
  expect(result.current.preferredDisplayTabId).toBe(fileDisplayTabId(filePath));
  expect(openPath).not.toHaveBeenCalled();
});

test.each([FilePreviewOrigin.Message, FilePreviewOrigin.Summary])(
  'does not open an unsupported %s file after switching sessions during preview inspection',
  async origin => {
    let finishRead!: (result: FilePreviewReadResult) => void;
    const readPreviewFile = vi.fn(
      () =>
        new Promise<FilePreviewReadResult>(resolve => {
          finishRead = resolve;
        }),
    );
    const openPath = vi.fn();
    vi.stubGlobal('electron', { shell: { readPreviewFile, openPath } });
    const { result } = renderHook(usePreviewHarness);
    act(() => {
      window.dispatchEvent(
        new CustomEvent('cowork:preview-file', {
          detail: { filePath: 'E:/output/report.docx', origin },
        }),
      );
      result.current.switchSession();
    });
    await act(async () => {
      finishRead({ success: false, unsupportedType: true });
    });
    expect(openPath).not.toHaveBeenCalled();
    expect(result.current.filePreviews).toEqual([]);
  },
);

test.each(['unsupported', 'supported', 'error'])(
  'ignores a late %s Summary file result after switching away and back to the same session',
  async kind => {
    let finishRead!: (result: FilePreviewReadResult) => void;
    let rejectRead!: (error: Error) => void;
    const readPreviewFile = vi.fn(
      () =>
        new Promise<FilePreviewReadResult>((resolve, reject) => {
          finishRead = resolve;
          rejectRead = reject;
        }),
    );
    const openPath = vi.fn();
    const revokePreviewFileEdit = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('electron', { shell: { readPreviewFile, openPath, revokePreviewFileEdit } });
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const { result } = renderHook(usePreviewHarness);
    act(() => {
      window.dispatchEvent(
        new CustomEvent('cowork:preview-file', {
          detail: {
            filePath: 'E:/output/report.md',
            origin: FilePreviewOrigin.Summary,
            isCurrent: result.current.captureNavigationScope(),
          },
        }),
      );
      result.current.switchSession();
      result.current.switchSession('session-a');
    });
    dispatch.mockClear();
    await act(async () => {
      if (kind === 'error') rejectRead(new Error('read failed'));
      else
        finishRead(
          kind === 'unsupported'
            ? { success: false, unsupportedType: true }
            : {
                success: true,
                filePath: 'E:/output/report.md',
                content: 'report',
                editToken: 'old-grant',
                version: '1',
              },
        );
    });
    expect(openPath).not.toHaveBeenCalled();
    expect(result.current.filePreviews).toEqual([]);
    expect(result.current.unsupportedFilePreviews).toEqual([]);
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'app:showToast' }));
    if (kind === 'supported') expect(revokePreviewFileEdit).toHaveBeenCalledWith('old-grant');
  },
);

test.each(['text', 'image', 'unsupported', 'existing'])(
  'replaces the open-file tab when a %s preview opens from the workspace tree',
  async kind => {
    const filePath = kind === 'image' ? 'E:/notes.png' : 'E:/notes.md';
    const readPreviewFile = vi
      .fn()
      .mockResolvedValue(
        kind === 'unsupported'
          ? { success: false, unsupportedType: true }
          : { success: true, filePath, content: 'notes', editToken: 'grant', version: '1' },
      );
    vi.stubGlobal('electron', { shell: { readPreviewFile } });
    const { result } = renderHook(usePreviewHarness);
    const selectFile = () =>
      window.dispatchEvent(
        new CustomEvent('cowork:preview-file', {
          detail: { filePath, keepWorkspaceFilesOpen: true },
        }),
      );
    if (kind === 'existing')
      await act(async () => {
        selectFile();
      });
    act(() => result.current.openFiles());
    expect(result.current.isWorkspaceFilesTabOpen).toBe(true);
    expect(result.current.preferredDisplayTabId).toBe(WORKSPACE_FILES_DISPLAY_TAB_ID);
    await act(async () => {
      selectFile();
    });
    expect(result.current.isWorkspaceFilesTabOpen).toBe(false);
    expect(result.current.isWorkspaceFilesOpen).toBe(true);
    expect(result.current.preferredDisplayTabId).toBe(fileDisplayTabId(filePath));
    if (kind !== 'unsupported') expect(result.current.filePreviews).toHaveLength(1);
    if (kind === 'existing') expect(readPreviewFile).toHaveBeenCalledTimes(1);
  },
);

test('keeps the open-file tab selected after the chosen file cannot be read', async () => {
  vi.stubGlobal('electron', {
    shell: { readPreviewFile: vi.fn().mockResolvedValue({ success: false, notFound: true }) },
  });
  const { result } = renderHook(usePreviewHarness);
  act(() => result.current.openFiles());
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', {
        detail: { filePath: 'E:/missing.md', keepWorkspaceFilesOpen: true },
      }),
    );
  });
  expect(result.current.isWorkspaceFilesTabOpen).toBe(true);
  expect(result.current.preferredDisplayTabId).toBe(WORKSPACE_FILES_DISPLAY_TAB_ID);
  expect(result.current.filePreviews).toHaveLength(0);
});

test.each(['html', 'image', 'existing', 'unsupported'])(
  'preserves the visible file tree by default when opening an %s file',
  async kind => {
    const filePath = kind === 'image' ? 'E:/page.png' : 'E:/page.html';
    const readPreviewFile = vi
      .fn()
      .mockResolvedValue(
        kind === 'unsupported'
          ? { success: false, unsupportedType: true }
          : { success: true, filePath, content: '<h1>Page</h1>', editToken: 'grant', version: '1' },
      );
    vi.stubGlobal('electron', { shell: { readPreviewFile } });
    const { result } = renderHook(usePreviewHarness);
    const openFile = () =>
      window.dispatchEvent(new CustomEvent('cowork:preview-file', { detail: { filePath } }));
    if (kind === 'existing')
      await act(async () => {
        openFile();
      });
    act(() => result.current.openFiles());
    await act(async () => {
      openFile();
    });
    expect(result.current.isWorkspaceFilesOpen).toBe(true);
    expect(result.current.preferredDisplayTabId).toBe(fileDisplayTabId(filePath));
  },
);

test('still honors an explicit request to hide the file tree', async () => {
  const filePath = 'E:/page.html';
  const readPreviewFile = vi.fn().mockResolvedValue({
    success: true,
    filePath,
    content: '<h1>Page</h1>',
    editToken: 'grant',
    version: '1',
  });
  vi.stubGlobal('electron', { shell: { readPreviewFile } });
  const { result } = renderHook(usePreviewHarness);
  act(() => result.current.openFiles());
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', {
        detail: { filePath, keepWorkspaceFilesOpen: false },
      }),
    );
  });
  expect(result.current.isWorkspaceFilesOpen).toBe(false);
});

test('reuses the image preview tab when a recording screenshot is opened repeatedly', () => {
  const { result } = renderHook(usePreviewHarness);
  const openScreenshot = () =>
    window.dispatchEvent(
      new CustomEvent(IMAGE_PREVIEW_EVENT, {
        detail: { src: imageSource, alt: 'Step screenshot 1' },
      }),
    );
  act(() => {
    openScreenshot();
  });
  const tabId = result.current.preferredDisplayTabId;
  act(() => {
    openScreenshot();
    openScreenshot();
  });
  expect(result.current.filePreviews).toHaveLength(1);
  expect(result.current.filePreviews[0]).toMatchObject({ kind: 'image', src: imageSource });
  expect(result.current.preferredDisplayTabId).toBe(tabId);
  expect(result.current.isDisplayPanelOpen).toBe(true);
});

test.each(['file', 'thumbnail', 'existing-image'])(
  'keeps the %s selected when a slower text read completes',
  async entry => {
    let finishRead!: (result: FilePreviewReadResult) => void;
    const readPreviewFile = vi.fn(
      () =>
        new Promise<FilePreviewReadResult>(resolve => {
          finishRead = resolve;
        }),
    );
    const revokePreviewFileEdit = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('electron', { shell: { readPreviewFile, revokePreviewFileEdit } });
    const { result } = renderHook(usePreviewHarness);
    const imageEvent = () =>
      entry === 'file'
        ? new CustomEvent('cowork:preview-file', { detail: { filePath: 'E:/output/image.png' } })
        : new CustomEvent(IMAGE_PREVIEW_EVENT, { detail: { src: imageSource, alt: 'image' } });
    if (entry === 'existing-image')
      act(() => {
        window.dispatchEvent(imageEvent());
      });
    act(() => {
      window.dispatchEvent(
        new CustomEvent('cowork:preview-file', { detail: { filePath: 'E:/output/notes.txt' } }),
      );
    });
    act(() => {
      window.dispatchEvent(imageEvent());
    });
    const selectedImageTab = result.current.preferredDisplayTabId;
    expect(result.current.filePreviews).toHaveLength(1);
    expect(result.current.filePreviews[0].kind).toBe('image');
    expect(result.current.isDisplayPanelOpen).toBe(true);

    await act(async () => {
      finishRead({
        success: true,
        filePath: 'E:/output/notes.txt',
        content: 'notes',
        editToken: 'old-grant',
        version: '1',
      });
    });

    expect(result.current.preferredDisplayTabId).toBe(selectedImageTab);
    expect(result.current.filePreviews).toHaveLength(1);
    expect(revokePreviewFileEdit).toHaveBeenCalledWith('old-grant');
  },
);

test('does not surface errors from a text request superseded by an image', async () => {
  let rejectRead!: (error: Error) => void;
  const readPreviewFile = vi.fn(
    () =>
      new Promise((_resolve, reject) => {
        rejectRead = reject;
      }),
  );
  vi.stubGlobal('electron', { shell: { readPreviewFile } });
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  renderHook(usePreviewHarness);
  act(() => {
    window.dispatchEvent(
      new CustomEvent('cowork:preview-file', { detail: { filePath: 'E:/notes.txt' } }),
    );
  });
  act(() => {
    window.dispatchEvent(new CustomEvent(IMAGE_PREVIEW_EVENT, { detail: { src: imageSource } }));
  });
  dispatch.mockClear();
  await act(async () => {
    rejectRead(new Error('read failed'));
  });
  expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'app:showToast' }));
});
