// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { OwnerDocumentContext } from '@/shared/dom/ownerDocument';

import { FILE_PREVIEW_EVENT } from './filePreviewNavigation';
import { renderMarkdownFilePreview } from './markdownFilePreview';
import PreviewMarkdown from './PreviewMarkdown';

const mocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  renderMermaidSvg: vi.fn().mockResolvedValue('<svg data-testid="diagram"></svg>'),
}));

vi.mock('mermaid', () => ({ default: { initialize: mocks.initialize } }));
vi.mock('@/libs/openclaw-chat/components/markdown/mermaidRenderer', () => ({
  renderMermaidSvg: mocks.renderMermaidSvg,
}));
vi.mock('@/services/i18n', () => ({
  i18nService: { t: (key: string) => key, getLanguage: () => 'en' },
}));

describe('PreviewMarkdown', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.stubGlobal('crypto', { randomUUID: () => 'diagram-id' });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test('puts Mermaid output in the sidebar document after measuring in the renderer document', async () => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const sidebarDocument = frame.contentDocument!;
    const source = 'flowchart LR\nA["Start<br>input"] --> B["Result"]';
    const markdown = ['```mermaid', source, '```'].join('\n');
    const html = renderMarkdownFilePreview(markdown, 'E:/project/README.md');
    const { unmount } = render(
      createPortal(
        <OwnerDocumentContext.Provider value={sidebarDocument}>
          <PreviewMarkdown mermaidIdPrefix="file" html={html} />
        </OwnerDocumentContext.Provider>,
        sidebarDocument.body,
      ),
    );

    try {
      await waitFor(() => expect(sidebarDocument.querySelector('.mermaid-preview svg')).toBeTruthy());
      expect(mocks.renderMermaidSvg).toHaveBeenCalledExactlyOnceWith('file-diagram-id', `${source}\n`);
    } finally {
      unmount();
      frame.remove();
    }
  });

  test('copies fenced code through the shared preview action', async () => {
    const source = '  title: Sample\n';
    render(
      <PreviewMarkdown
        mermaidIdPrefix="plan"
        html={renderMarkdownFilePreview(`\`\`\`yaml\n${source}\`\`\``, 'E:/project/README.md')}
      />,
    );

    const copyButton = screen.getByRole('button', { name: 'copyToClipboard' });
    fireEvent.click(copyButton);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(source));
    expect(copyButton.classList.contains('copied')).toBe(true);
    expect(copyButton.getAttribute('aria-label')).toBe('copied');
  });

  test('renders a README with HTML containers, local images, and document links', () => {
    const markdown = [
      '<div align="center">',
      '',
      '<p><a href="./docs/模型%20指南.md"><img src="./assets/封面%20%23.svg" width="100%" alt="Cover"></a></p>',
      '',
      '</div>',
      '',
      '<a href="#模型评测">Go to results</a>',
      '',
      '[Same document](./README.md#模型评测)',
      '',
      '<a id="模型评测"></a>',
      '',
      '<details>',
      '<summary>Results</summary>',
      '',
      '**Markdown inside HTML**',
      '',
      '<table><tr><td colspan="2" align="center">Model</td></tr></table>',
      '',
      '</details>',
      '',
      '![Diagram](./assets/diagram.png)',
    ].join('\n');
    const openFile = vi.fn();
    window.addEventListener(FILE_PREVIEW_EVENT, openFile, { once: true });
    const { container } = render(
      <PreviewMarkdown
        mermaidIdPrefix="file"
        html={renderMarkdownFilePreview(markdown, 'E:\\work space\\README.md')}
      />,
    );

    const cover = screen.getByRole('img', { name: 'Cover' });
    expect(cover.closest('div[align="center"]')).toBeTruthy();
    expect(cover.getAttribute('src')).toBe(
      'localfile:///E:/work%20space/assets/%E5%B0%81%E9%9D%A2%20%23.svg',
    );
    expect(cover.getAttribute('width')).toBe('100%');
    expect(screen.getByRole('img', { name: 'Diagram' }).getAttribute('src')).toBe(
      'localfile:///E:/work%20space/assets/diagram.png',
    );
    expect(screen.getByText('Results').closest('details')?.open).toBe(false);
    expect(screen.getByText('Markdown inside HTML').tagName).toBe('STRONG');
    expect(screen.getByText('Model').getAttribute('colspan')).toBe('2');

    const anchor = container.querySelector('[data-markdown-anchor="模型评测"]')!;
    const scrollIntoView = vi.fn();
    Object.defineProperty(anchor, 'scrollIntoView', { value: scrollIntoView });
    fireEvent.click(screen.getByRole('link', { name: 'Go to results' }));
    expect(scrollIntoView).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('link', { name: 'Same document' }));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    fireEvent.click(cover);
    expect(openFile.mock.calls[0][0].detail).toEqual({
      filePath: 'E:\\work space\\docs\\模型 指南.md',
      keepWorkspaceFilesOpen: true,
    });
  });

  test('renders remote images and generated styles with sanitized document markup', () => {
    const markdown = [
      '<div class="custom" style="color: red" data-code="plain">Text</div>',
      '<iframe title="Embedded page"></iframe>',
      '<input type="image" src="https://example.invalid/button.png" alt="Image button">',
      '<img src="https://example.invalid/cover.svg#view" onerror="return false" alt="Remote HTML">',
      '<img src="../cover.png" alt="Outside">',
      '',
      '![Remote Markdown](http://images.example.invalid/chart.png?size=2&theme=dark)',
      '',
      '| Right |',
      '| ----: |',
      '| value |',
      '',
      '- [x] Task',
      '',
      '$x^2$',
    ].join('\n');
    const { container } = render(
      <PreviewMarkdown
        mermaidIdPrefix="file"
        html={renderMarkdownFilePreview(markdown, '/project/README.md')}
      />,
    );

    expect(screen.getByText('Text').getAttributeNames()).toEqual([]);
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.queryByAltText('Image button')).toBeNull();
    const remoteHtmlImage = screen.getByAltText('Remote HTML');
    const htmlSource = new URL(remoteHtmlImage.getAttribute('src')!);
    expect(htmlSource.href).toMatch(/^markdown-image:\/\/remote\/\?/u);
    expect(htmlSource.searchParams.get('url')).toBe('https://example.invalid/cover.svg');
    expect(htmlSource.hash).toBe('#view');
    expect(remoteHtmlImage.getAttribute('onerror')).toBeNull();
    const markdownSource = new URL(screen.getByAltText('Remote Markdown').getAttribute('src')!);
    expect(markdownSource.href).toMatch(/^markdown-image:\/\/remote\/\?/u);
    expect(markdownSource.searchParams.get('url')).toBe(
      'http://images.example.invalid/chart.png?size=2&theme=dark',
    );
    expect(screen.getByAltText('Outside').getAttribute('src')).toBeNull();
    expect(screen.getByRole('columnheader').style.textAlign).toBe('right');
    expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(true);
    expect(container.querySelector('.katex .strut[style]')).toBeTruthy();
  });
});
