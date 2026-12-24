// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef, useRef, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { i18nService } from '@/services/i18n';
import { OwnerDocumentContext } from '@/shared/dom/ownerDocument';

import CoworkDisplayPanel from '../display/CoworkDisplayPanel';
import { fileDisplayTabId, WORKSPACE_FILES_DISPLAY_TAB_ID } from '../display/tabs/displayTabIds';
import FilePreviewDrawer, { type FilePreviewDrawerHandle } from './FilePreviewDrawer';
import UnsupportedFilePreview from './UnsupportedFilePreview';

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange?: (value: string) => void }) => (
    <textarea
      aria-label="File editor"
      value={value}
      onChange={event => onChange?.(event.target.value)}
    />
  ),
}));
vi.mock('./markdownFilePreview', () => ({
  renderMarkdownFilePreview: (content: string) => content,
}));
vi.mock('./PreviewMarkdown', () => ({
  default: ({ html }: { html: string }) => <div>{html}</div>,
}));
vi.mock('./HtmlFilePreview', () => ({
  default: ({ filePath, isVisible }: { filePath: string; isVisible: boolean }) => (
    <div data-testid="html-rendered-preview" data-visible={isVisible}>
      {filePath}
    </div>
  ),
}));
vi.mock('./NativeFilePreview', () => ({
  default: ({ url, isVisible }: { url: string; isVisible: boolean }) => (
    <div data-testid="native-document-preview" data-visible={isVisible}>
      {url}
    </div>
  ),
}));

const textPath = 'E:/work/notes.md';
const imagePath = 'E:/work/image.png';
const unsupportedPath = 'E:/work/archive.zip';
const shell = {
  authorizePreviewFileEdit: vi.fn(),
  readPreviewFile: vi.fn(),
  revokePreviewFileEdit: vi.fn(),
  writePreviewFile: vi.fn(),
  showItemInFolder: vi.fn(),
  openPath: vi.fn(),
  openPathWith: vi.fn(),
};

function PreviewHarness({ filePath = textPath }: { filePath?: string }) {
  const textPath = filePath;
  const [selected, setSelected] = useState<string | null>(textPath);
  const [treeOpen, setTreeOpen] = useState(true);
  const textPreviewRef = useRef<FilePreviewDrawerHandle>(null);
  return (
    <CoworkDisplayPanel
      activeTabId={
        selected === 'browser'
          ? 'browser:page'
          : selected
            ? fileDisplayTabId(selected)
            : WORKSPACE_FILES_DISPLAY_TAB_ID
      }
      isOpen
      onClose={() => undefined}
      tabs={[
        ...[textPath, imagePath, unsupportedPath].map(filePath => ({
          id: fileDisplayTabId(filePath),
          label: filePath.split('/').pop()!,
          icon: null,
          onSelect: () => setSelected(filePath),
          onClose: async () => {
            if (
              filePath === textPath &&
              !((await textPreviewRef.current?.requestTransition()) ?? true)
            )
              return false;
            setSelected(null);
          },
        })),
        {
          id: 'browser:page',
          label: 'New tab',
          icon: null,
          onSelect: () => {
            setSelected('browser');
            setTreeOpen(false);
          },
        },
      ]}
      workspacePath="E:/work"
      sidePanel={<div>File tree</div>}
      sidePanelVisible={treeOpen}
      onSidePanelToggle={() => setTreeOpen(open => !open)}
    >
      <FilePreviewDrawer
        ref={textPreviewRef}
        embedded
        preview={
          filePath.endsWith('.pdf')
            ? { kind: 'pdf', filePath, url: 'file:///E:/work/report.pdf' }
            : { filePath: textPath, editToken: 'text-grant', version: 'v1', content: '# Notes' }
        }
        isObscured={selected !== textPath}
        onClose={() => setSelected(null)}
      />
      <FilePreviewDrawer
        embedded
        preview={{
          kind: 'image',
          filePath: imagePath,
          label: 'image.png',
          src: 'localfile:///image.png',
        }}
        isObscured={selected !== imagePath}
        onClose={() => setSelected(null)}
      />
      <UnsupportedFilePreview
        filePath={unsupportedPath}
        isObscured={selected !== unsupportedPath}
        onClose={() => setSelected(null)}
      />
    </CoworkDisplayPanel>
  );
}

beforeEach(() => {
  i18nService.setLanguage('en', { persist: false });
  vi.clearAllMocks();
  shell.authorizePreviewFileEdit.mockResolvedValue({ success: true });
  shell.readPreviewFile.mockReset();
  shell.revokePreviewFileEdit.mockResolvedValue({ success: true });
  shell.writePreviewFile.mockResolvedValue({ success: true, version: 'v2' });
  shell.showItemInFolder.mockResolvedValue({ success: true });
  shell.openPath.mockResolvedValue({ success: true });
  shell.openPathWith.mockResolvedValue({ success: true });
  Object.defineProperty(window, 'electron', { configurable: true, value: { shell } });
});

afterEach(cleanup);

it('shows a PDF in the native browser with file actions and no source editing', async () => {
  render(<PreviewHarness filePath="E:/work/report.pdf" />);
  const preview = screen.getByTestId('native-document-preview');
  expect(preview.textContent).toBe('file:///E:/work/report.pdf');
  expect(screen.getByText('File tree')).toBeTruthy();
  const toolbar = screen.getByRole('toolbar', { name: 'File information' });
  expect(within(toolbar).getByLabelText('E:/work/report.pdf')).toBeTruthy();
  expect(within(toolbar).queryByRole('button', { name: 'Edit' })).toBeNull();
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Show in folder' }));
  await waitFor(() => expect(shell.showItemInFolder).toHaveBeenCalledWith('E:/work/report.pdf'));
  expect(shell.authorizePreviewFileEdit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('tab', { name: 'image.png' }));
  expect(screen.getByTestId('native-document-preview')).toBe(preview);
  expect(preview.getAttribute('data-visible')).toBe('false');
  fireEvent.click(screen.getByRole('tab', { name: 'report.pdf' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close: report.pdf' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['.html', '.htm', '.xhtml'])(
  'renders a local %s file by default and keeps the file tree while editing and previewing',
  async extension => {
    const path = `E:/work/page${extension}`;
    render(<PreviewHarness filePath={path} />);
    expect(screen.getByTestId('html-rendered-preview')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'File editor' })).toBeNull();
    expect(screen.getByText('File tree')).toBeTruthy();
    expect(shell.authorizePreviewFileEdit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = await screen.findByRole('textbox', { name: 'File editor' });
    expect(shell.authorizePreviewFileEdit).toHaveBeenCalledWith({
      editToken: 'text-grant',
      expectedVersion: 'v1',
    });
    fireEvent.change(editor, { target: { value: '<h1>Updated page</h1>' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and preview' }));
    await screen.findByTestId('html-rendered-preview');
    expect(shell.writePreviewFile).toHaveBeenCalledWith({
      content: '<h1>Updated page</h1>',
      editToken: 'text-grant',
      expectedVersion: 'v1',
    });
    expect(screen.getByText('File tree')).toBeTruthy();
  },
);

it('keeps the HTML draft in the editor when saving before preview fails', async () => {
  shell.writePreviewFile.mockResolvedValue({ success: false, conflict: true });
  render(<PreviewHarness filePath="E:/work/page.html" />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'File editor' }), {
    target: { value: '<h1>Unsaved page</h1>' },
  });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save and preview' })));
  expect(screen.queryByTestId('html-rendered-preview')).toBeNull();
  expect((screen.getByRole('textbox', { name: 'File editor' }) as HTMLTextAreaElement).value).toBe(
    '<h1>Unsaved page</h1>',
  );
});

it('keeps the native preview available for HTML encoded outside UTF-8', () => {
  render(<FilePreviewDrawer preview={{ kind: 'unsupported-encoding', filePath: 'E:/work/page.html' }} onClose={() => undefined} />);
  expect(screen.getByTestId('html-rendered-preview')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('Source editing requires UTF-8.');
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(shell.authorizePreviewFileEdit).not.toHaveBeenCalled();
});

it.each([
  { choice: 'Cancel', expectedDraft: '# My draft', diskReads: 0 },
  { choice: 'Reload', expectedDraft: '# Disk version', diskReads: 1 },
])('resolves a reauthorization reload with $choice', async ({ choice, expectedDraft, diskReads }) => {
  shell.authorizePreviewFileEdit
    .mockResolvedValueOnce({ success: true })
    .mockResolvedValueOnce({ success: false, conflict: true, reload: true });
  shell.writePreviewFile.mockResolvedValue({ success: false, unauthorized: true });
  shell.readPreviewFile.mockResolvedValue({
    success: true, filePath: textPath, content: '# Disk version', editToken: 'disk-grant', version: 'v2',
  });
  render(<PreviewHarness />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editor = (await screen.findByRole('textbox', { name: 'File editor' })) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: '# My draft' } });
  const save = screen.getByRole('button', { name: 'Save (Ctrl/Cmd+S)' });
  await act(async () => fireEvent.click(save));
  fireEvent.click(save);

  const dialog = await screen.findByRole('dialog', { name: 'Reload the version on disk?' });
  await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: choice })));

  expect(editor.value).toBe(expectedDraft);
  expect(shell.readPreviewFile).toHaveBeenCalledTimes(diskReads);
});

it('keeps edits made after the user chose to reload on a save conflict', async () => {
  shell.writePreviewFile.mockResolvedValueOnce({ success: false, conflict: true, reload: true });
  let finishRead!: (value: object) => void;
  shell.readPreviewFile.mockReturnValue(new Promise(resolve => { finishRead = resolve; }));
  render(<PreviewHarness />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editor = (await screen.findByRole('textbox', { name: 'File editor' })) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: '# My draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save (Ctrl/Cmd+S)' }));
  await waitFor(() => expect(shell.readPreviewFile).toHaveBeenCalledWith(textPath));
  fireEvent.change(editor, { target: { value: '# Edited during reload' } });
  await act(async () => finishRead({
    success: true, filePath: textPath, content: '# Disk content', editToken: 'new-grant', version: 'v2',
  }));

  expect(editor.value).toBe('# Edited during reload');
  expect(shell.revokePreviewFileEdit).toHaveBeenCalledWith('new-grant');
  fireEvent.click(screen.getByRole('button', { name: 'Save (Ctrl/Cmd+S)' }));
  await waitFor(() => expect(shell.writePreviewFile).toHaveBeenLastCalledWith({
    content: '# Edited during reload', editToken: 'text-grant', expectedVersion: 'v1',
  }));
});

it('keeps the active file actions beside its path while retaining drafts across tabs and tree visibility', async () => {
  render(<PreviewHarness />);
  const toolbar = screen.getByRole('toolbar', { name: 'File information' });
  expect(within(toolbar).getByLabelText(textPath)).toBeTruthy();
  expect(within(toolbar).getByText('work')).toBeTruthy();
  expect(within(toolbar).getByText('notes.md')).toBeTruthy();
  expect(within(toolbar).getByTitle(textPath)).toBeTruthy();
  expect(within(toolbar).queryByRole('button', { name: 'Close' })).toBeNull();
  expect(document.querySelector('.file-preview-header')).toBeNull();
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Edit' }));
  const editor = await screen.findByRole('textbox', { name: 'File editor' });
  fireEvent.change(editor, { target: { value: '# Updated notes' } });
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Hide file tree' }));
  expect(within(toolbar).getByRole('button', { name: 'Save (Ctrl/Cmd+S)' })).toBeTruthy();

  fireEvent.click(screen.getByRole('tab', { name: 'image.png' }));
  expect(within(toolbar).queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(within(toolbar).queryByRole('button', { name: 'Save (Ctrl/Cmd+S)' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'notes.md' }));
  expect((screen.getByRole('textbox', { name: 'File editor' }) as HTMLTextAreaElement).value).toBe(
    '# Updated notes',
  );
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Show in folder' }));
  await waitFor(() => expect(shell.showItemInFolder).toHaveBeenCalledWith(textPath));
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Save (Ctrl/Cmd+S)' }));
  await waitFor(() =>
    expect(shell.writePreviewFile).toHaveBeenCalledWith({
      content: '# Updated notes',
      editToken: 'text-grant',
      expectedVersion: 'v1',
    }),
  );
  await waitFor(() =>
    expect(within(toolbar).queryByRole('button', { name: 'Save (Ctrl/Cmd+S)' })).toBeNull(),
  );
});

it('preserves the unsaved confirmation when closing the tab and restores the workspace badge', async () => {
  render(<PreviewHarness />);
  const toolbar = screen.getByRole('toolbar', { name: 'File information' });
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Edit' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'File editor' }), {
    target: { value: '# Draft' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close: notes.md' }));
  const dialog = await screen.findByRole('dialog');
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  });
  expect(within(toolbar).getByLabelText(textPath)).toBeTruthy();
  expect((screen.getByRole('textbox', { name: 'File editor' }) as HTMLTextAreaElement).value).toBe(
    '# Draft',
  );

  fireEvent.click(screen.getByRole('button', { name: 'Close: notes.md' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(within(toolbar).getByLabelText('E:/work')).toBeTruthy());
  expect(within(toolbar).getByText('E:')).toBeTruthy();
  expect(within(toolbar).queryByRole('button', { name: 'Close' })).toBeNull();
  expect(shell.writePreviewFile).toHaveBeenCalledWith({
    content: '# Draft',
    editToken: 'text-grant',
    expectedVersion: 'v1',
  });
});

it('traps keyboard focus in the window that requested closure and preserves the save prompts', async () => {
  const detached = document.createElement('iframe');
  const cleanupButton = document.createElement('button');
  cleanupButton.textContent = 'Clean up';
  document.body.append(detached, cleanupButton);
  const underlyingKeyDown = vi.fn();
  document.addEventListener('keydown', underlyingKeyDown);
  const drawer = createRef<FilePreviewDrawerHandle>();
  try {
    const { container } = render(
      <OwnerDocumentContext.Provider value={detached.contentDocument}>
        <FilePreviewDrawer
          ref={drawer}
          preview={{ filePath: 'E:/work/data.json', editToken: 'text-grant', version: 'v1', content: '{}' }}
          onClose={vi.fn()}
        />
      </OwnerDocumentContext.Provider>,
    );
    const editor = await waitFor(() => {
      const input = container.querySelector('.file-preview-editor-pane')?.shadowRoot?.querySelector('textarea');
      expect(input).toBeTruthy();
      return input!;
    });
    fireEvent.change(editor, { target: { value: '{' } });
    container.hidden = true;
    cleanupButton.focus();

    let closing!: Promise<boolean>;
    act(() => { closing = drawer.current!.requestTransition(document); });
    const dialog = await screen.findByRole('dialog');
    expect(container.contains(dialog)).toBe(false);
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    const save = within(dialog).getByRole('button', { name: 'Save' });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(save);
    fireEvent.keyDown(save, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(closing).resolves.toBe(false);
    expect(underlyingKeyDown).not.toHaveBeenCalled();
    expect(shell.writePreviewFile).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(cleanupButton));

    act(() => { closing = drawer.current!.requestTransition(document); });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save anyway' }));
    await act(async () => { expect(await closing).toBe(true); });
    expect(shell.writePreviewFile).toHaveBeenCalledWith({
      content: '{', editToken: 'text-grant', expectedVersion: 'v1',
    });
  } finally {
    document.removeEventListener('keydown', underlyingKeyDown);
    cleanupButton.remove();
    detached.remove();
  }
});

it('restores file actions and the authorized dirty draft after visiting a browser tab', async () => {
  render(<PreviewHarness />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'File editor' }), {
    target: { value: '# Retained draft' },
  });
  const revocationsBeforeSwitch = shell.revokePreviewFileEdit.mock.calls.length;
  fireEvent.click(screen.getByRole('tab', { name: 'New tab' }));
  expect(screen.queryByRole('toolbar', { name: 'File information' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save (Ctrl/Cmd+S)' })).toBeNull();

  fireEvent.click(screen.getByRole('tab', { name: 'notes.md' }));
  const toolbar = screen.getByRole('toolbar', { name: 'File information' });
  expect(within(toolbar).getByRole('button', { name: 'Save (Ctrl/Cmd+S)' })).toBeTruthy();
  expect(within(toolbar).getByLabelText(textPath)).toBeTruthy();
  expect((screen.getByRole('textbox', { name: 'File editor' }) as HTMLTextAreaElement).value).toBe(
    '# Retained draft',
  );
  expect(shell.authorizePreviewFileEdit).toHaveBeenCalledTimes(1);
  expect(shell.revokePreviewFileEdit).toHaveBeenCalledTimes(revocationsBeforeSwitch);
});

it('uses the shared row for image reset and native actions for the selected unsupported file', async () => {
  render(<PreviewHarness />);
  const toolbar = screen.getByRole('toolbar', { name: 'File information' });
  fireEvent.click(screen.getByRole('tab', { name: 'image.png' }));
  const image = screen.getByRole('img');
  fireEvent.wheel(image.parentElement!, { deltaY: -300 });
  expect(image.style.transform).not.toContain('scale(1)');
  fireEvent.click(
    within(toolbar).getByRole('button', { name: i18nService.t('coworkImagePreviewReset') }),
  );
  expect(image.style.transform).toContain('scale(1)');

  fireEvent.click(screen.getByRole('tab', { name: 'archive.zip' }));
  expect(
    within(toolbar).queryByRole('button', { name: i18nService.t('coworkImagePreviewReset') }),
  ).toBeNull();
  const unsupportedPreview = screen.getByRole('region', {
    name: i18nService.t('coworkUnsupportedFilePreviewTitle'),
  });
  const inlineOpenButton = within(unsupportedPreview).getByRole('button', {
    name: i18nService.t('coworkUnsupportedFileOpenDefault'),
  });
  expect(within(inlineOpenButton).getByText('Open with default app').className).not.toContain(
    'sr-only',
  );
  expect(shell.openPath).not.toHaveBeenCalled();
  fireEvent.click(inlineOpenButton);
  await waitFor(() => expect(shell.openPath).toHaveBeenCalledWith(unsupportedPath));
  await waitFor(() => expect((inlineOpenButton as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(
    within(toolbar).getByRole('button', {
      name: i18nService.t('coworkUnsupportedFileOpenDefault'),
    }),
  );
  await waitFor(() => expect(shell.openPath).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(
      (
        within(toolbar).getByRole('button', {
          name: i18nService.t('coworkUnsupportedFileOpenWith'),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(
    within(toolbar).getByRole('button', { name: i18nService.t('coworkUnsupportedFileOpenWith') }),
  );
  await waitFor(() => expect(shell.openPathWith).toHaveBeenCalledWith(unsupportedPath));
  expect(within(toolbar).queryByRole('button', { name: 'Close' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close: archive.zip' }));
  expect(within(toolbar).getByText('E:')).toBeTruthy();
});
