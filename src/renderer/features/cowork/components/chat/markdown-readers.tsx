import {
  ArrowDownTrayIcon, ArrowsPointingInIcon, ArrowsPointingOutIcon, BarsArrowDownIcon, CheckIcon,
  ClipboardIcon, CodeBracketIcon, ExclamationTriangleIcon, ListBulletIcon, PhotoIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode,
} from 'react';

import { highlightCode, normalizeCodeHighlightLanguage } from '@shared/markdown/codeHighlighting';
import { hasCompleteBoxDrawingFrame, normalizeMarkdownFenceContent } from '@shared/markdown/parser';
import { useLanguage } from '@/services/i18n';
import { getSavedPreferences, usePreferences } from '@/services/rendererPreferences';
import { downloadText } from '@/shared/dom/download-text';
import { parseJsonSource, tableToTsv, type JsonSourceNode } from './markdown-reader-data';
import { useMarkdownDiagram, ZoomableDiagram } from './markdown-diagram-reader';
import './markdown-readers.css';

const labels = {
  zh: {
    code: '代码', wrap: '换行', expand: '展开', collapse: '收起', tree: 'JSON 树', source: '源码', download: '下载',
    copy: '复制', copied: '已复制', failed: '复制失败', copyTable: '复制表格（TSV）', expandTable: '放大表格',
    diagram: '图表', expandDiagram: '放大图表', close: '关闭', more: '加载更多',
    rendering: '绘制中…', diagramError: '无法绘制图表，请查看源码。', diagramLimit: '图表超出预览限制，请查看源码。',
  },
  en: {
    code: 'Code', wrap: 'Wrap', expand: 'Expand', collapse: 'Collapse', tree: 'JSON tree', source: 'Source', download: 'Download',
    copy: 'Copy', copied: 'Copied', failed: 'Copy failed', copyTable: 'Copy table (TSV)', expandTable: 'Enlarge table',
    diagram: 'Diagram', expandDiagram: 'Enlarge diagram', close: 'Close', more: 'Load more',
    rendering: 'Rendering…', diagramError: 'Unable to render chart. Check the source.',
    diagramLimit: 'The diagram exceeds preview limits. Check the source.',
  },
};

const languageLabels = new Map(Object.entries({
  bash: 'Bash', sh: 'Shell', shell: 'Shell', c: 'C', cpp: 'C++', 'c++': 'C++', cxx: 'C++',
  csharp: 'C#', cs: 'C#', 'c#': 'C#', css: 'CSS', diff: 'Diff', patch: 'Diff', dockerfile: 'Dockerfile',
  docker: 'Dockerfile', go: 'Go', golang: 'Go', java: 'Java', javascript: 'JavaScript', js: 'JavaScript',
  jsx: 'JSX', json: 'JSON', kotlin: 'Kotlin', kt: 'Kotlin', kts: 'Kotlin', markdown: 'Markdown', md: 'Markdown',
  mermaid: 'Mermaid', php: 'PHP', powershell: 'PowerShell', pwsh: 'PowerShell', ps1: 'PowerShell',
  python: 'Python', py: 'Python', ruby: 'Ruby', rb: 'Ruby', rust: 'Rust', rs: 'Rust', sql: 'SQL',
  swift: 'Swift', typescript: 'TypeScript', ts: 'TypeScript', tsx: 'TSX', xml: 'XML', html: 'HTML', svg: 'SVG',
  yaml: 'YAML', yml: 'YAML',
}));

const copyFeedbackMs = 1300;
const tableLinks = 'a[href], button[data-web-url], button[data-file-path], button[data-review-path], ' +
  'button[data-chat-reference], button[data-markdown-image]';
const jsonPageSize = 100;

function useLabels() {
  return labels[useLanguage()];
}

function ReaderAction({ title, onClick, pressed, state, className, children }: {
  title: string; onClick(event: MouseEvent<HTMLButtonElement>): void; pressed?: boolean;
  state?: 'copy' | 'copied' | 'failed'; className?: string; children: ReactNode;
}) {
  return <button type="button" className={className} aria-label={title} title={title}
    aria-pressed={pressed} data-copy-state={state} onClick={onClick}>{children}</button>;
}

function ReaderCopy({ title, text }: { title?: string; text(): string }) {
  const t = useLabels();
  const [state, setState] = useState<'copy' | 'copied' | 'failed'>('copy');
  const operation = useRef(0);
  const timer = useRef<{ owner: Window; id: number }>();
  useEffect(() => () => {
    operation.current++;
    if (timer.current) timer.current.owner.clearTimeout(timer.current.id);
  }, []);
  const Icon = state === 'copied' ? CheckIcon : state === 'failed' ? ExclamationTriangleIcon : ClipboardIcon;
  return <ReaderAction className="chat-copy" state={state} title={state === 'copy' ? title ?? t.copy : t[state]}
    onClick={async event => {
      const owner = event.currentTarget.ownerDocument.defaultView;
      if (!owner) return;
      const current = ++operation.current;
      if (timer.current) timer.current.owner.clearTimeout(timer.current.id);
      let next: 'copied' | 'failed';
      try {
        await owner.navigator.clipboard.writeText(text());
        next = 'copied';
      } catch {
        next = 'failed';
      }
      if (operation.current !== current) return;
      setState(next);
      timer.current = { owner, id: owner.setTimeout(() => setState('copy'), copyFeedbackMs) };
    }}>
    <Icon aria-hidden="true" />
  </ReaderAction>;
}

function ReaderDialog({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const t = useLabels();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const document = dialog.ownerDocument;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body ||
          dialog.contains(document.activeElement))) opener.focus({ preventScroll: true });
    };
  }, []);
  return <dialog className="markdown-reader-dialog" ref={dialogRef} aria-label={title} onClose={onClose}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
    <div className="markdown-reader-dialog-bar">
      <ReaderAction title={t.close} onClick={() => dialogRef.current?.close()}><XMarkIcon aria-hidden="true" /></ReaderAction>
    </div>
    {children}
  </dialog>;
}

function JsonNode({ source, node }: { source: string; node: JsonSourceNode }) {
  const t = useLabels();
  const [shown, setShown] = useState(0);
  if (!node.children) return <div>{node.label}: {source.slice(node.start, node.end)}</div>;
  return <details onToggle={event => {
    if (event.currentTarget.open && !shown) setShown(jsonPageSize);
  }}>
    <summary>{node.label ? node.label + ' ' : ''}{source[node.start]}…{source[node.end - 1]} ({node.children.length})</summary>
    {!!shown && <div className="markdown-json-children">
      {node.children.slice(0, shown).map(child => <JsonNode key={child.start} source={source} node={child} />)}
      {node.children.length > shown && <button type="button" onClick={() => setShown(shown + jsonPageSize)}>{t.more}</button>}
    </div>}
  </details>;
}

function HighlightedSource({ source, language }: { source: string; language: string }) {
  const markup = useMemo(() => highlightCode(normalizeMarkdownFenceContent(source, language), language), [source, language]);
  const mode = normalizeCodeHighlightLanguage(language);
  const classes = [
    markup.includes('class="hljs-') ? 'hljs' : '',
    mode && /^[\w+.#-]+$/.test(mode) ? 'language-' + mode : '',
  ].filter(Boolean).join(' ');
  return <code className={classes || undefined} dangerouslySetInnerHTML={{ __html: markup }} />;
}

export interface MarkdownReaderPreferences {
  wrapped?: boolean;
  wrapBaseline?: boolean;
  expanded?: boolean;
  jsonView?: 'tree' | 'source';
  diagramSource?: boolean;
}

interface CodeReaderProps {
  source: string;
  language: string;
  complete: boolean;
  wrapMode?: 'preference' | 'scroll';
  preferences?: MarkdownReaderPreferences;
}

const CodeReader = memo(function CodeReader({ source, language, complete, wrapMode, preferences }: CodeReaderProps) {
  const t = useLabels();
  const { wrapCode } = usePreferences();
  const savedWrap = getSavedPreferences().wrapCode;
  const baseline = wrapMode === 'scroll' ? false : savedWrap;
  const previousBaseline = useRef(baseline);
  const [override, setOverride] = useState(() => preferences?.wrapBaseline === baseline ? preferences.wrapped : undefined);
  useEffect(() => {
    if (previousBaseline.current === baseline) return;
    previousBaseline.current = baseline;
    if (preferences) preferences.wrapped = undefined;
    setOverride(undefined);
  }, [baseline, preferences]);
  const wrapped = wrapMode !== 'scroll' && wrapCode !== savedWrap ? wrapCode : override ?? baseline;
  const [expanded, setExpanded] = useState(() => preferences?.expanded ?? false);
  const [jsonView, setJsonView] = useState(() => preferences?.jsonView);
  const json = useMemo(() => complete ? parseJsonSource(source) : null, [complete, source]);
  const tree = json && jsonView === 'tree';
  const boxDrawing = useMemo(() => hasCompleteBoxDrawingFrame(source), [source]);
  return <div className="chat-code markdown-reader markdown-code-reader" data-expanded={expanded}>
    <header className="chat-code__header markdown-reader-header">
      <span className="markdown-reader-title">
        <CodeBracketIcon aria-hidden="true" />
        {language ? languageLabels.get(language.toLowerCase()) ?? language : t.code}
      </span>
      <div className="markdown-reader-actions">
        <ReaderAction title={t.wrap} pressed={wrapped} onClick={() => {
          if (preferences) {
            preferences.wrapped = !wrapped;
            preferences.wrapBaseline = baseline;
          }
          setOverride(!wrapped);
        }}>
          <BarsArrowDownIcon aria-hidden="true" />
        </ReaderAction>
        <ReaderAction title={expanded ? t.collapse : t.expand} onClick={() => {
          if (preferences) preferences.expanded = !expanded;
          setExpanded(!expanded);
        }}>
          {expanded ? <ArrowsPointingInIcon aria-hidden="true" /> : <ArrowsPointingOutIcon aria-hidden="true" />}
        </ReaderAction>
        {json && <ReaderAction title={tree ? t.source : t.tree} onClick={() => {
          const next = tree ? 'source' : 'tree';
          if (preferences) preferences.jsonView = next;
          setJsonView(next);
        }}>
          {tree ? <CodeBracketIcon aria-hidden="true" /> : <ListBulletIcon aria-hidden="true" />}
        </ReaderAction>}
        <ReaderAction title={t.download} onClick={event => downloadText(event.currentTarget, source, 'code.txt')}>
          <ArrowDownTrayIcon aria-hidden="true" />
        </ReaderAction>
        <ReaderCopy text={() => source} />
      </div>
    </header>
    <pre className={'markdown-code-source' + (wrapped ? ' chat-pre--wrap' : '')} hidden={!!tree}
      data-box-drawing={boxDrawing || undefined}>
      <HighlightedSource language={language} source={source} />
    </pre>
    {json && jsonView && <div className="markdown-json-tree" hidden={!tree}>
      <JsonNode source={source} node={json} />
    </div>}
  </div>;
});

export function MarkdownCodeReader(props: CodeReaderProps) {
  const language = props.language.toLowerCase();
  return language === 'mermaid' && props.complete
    ? <MarkdownDiagramReader source={props.source} preferences={props.preferences} />
    : <CodeReader {...props} />;
}

export const MarkdownTableReader = memo(function MarkdownTableReader({ html, onContentClick, onContentAuxClick }: {
  /** Sanitized table markup, including the existing controlled link targets. */
  html: string;
  onContentClick?(event: MouseEvent<HTMLDivElement>): void;
  onContentAuxClick?(event: MouseEvent<HTMLDivElement>): void;
}) {
  const t = useLabels();
  const body = useRef<HTMLDivElement>(null);
  const dialogBody = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (!expanded || !body.current || !dialogBody.current) return;
    const original = body.current;
    const targets = new Map(Array.from(dialogBody.current.querySelectorAll<HTMLImageElement>('img[data-file-image]'),
      image => [image.dataset.fileImage, image]));
    if (!targets.size) return;
    const copySource = (image: HTMLImageElement) => {
      const source = image.getAttribute('src');
      const clone = targets.get(image.dataset.fileImage);
      // File preview resolves resource URLs in the existing workspace scope.
      // Copy that result without loading another resource through IPC.
      if (source && clone && clone.getAttribute('src') !== source) clone.setAttribute('src', source);
    };
    function loaded(event: Event) {
      if (event.target instanceof HTMLImageElement) copySource(event.target);
    }
    original.addEventListener('load', loaded, true);
    original.querySelectorAll<HTMLImageElement>('img[data-file-image]').forEach(copySource);
    return () => original.removeEventListener('load', loaded, true);
  }, [expanded, html]);
  function forwardLink(event: MouseEvent<HTMLDivElement>) {
    const target = event.target instanceof Element && event.target.closest(tableLinks);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const index = Array.from(event.currentTarget.querySelectorAll(tableLinks)).indexOf(target);
    const original = body.current?.querySelectorAll<HTMLElement>(tableLinks)[index];
    if (!original) return;
    event.currentTarget.closest('dialog')?.close();
    if (event.button === 1) {
      original.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
    } else original.click();
  }
  return <div className="markdown-reader markdown-table-reader">
    <div className="markdown-reader-actions">
      <ReaderAction title={t.expandTable} onClick={() => setExpanded(true)}><ArrowsPointingOutIcon aria-hidden="true" /></ReaderAction>
      <ReaderCopy title={t.copyTable} text={() => {
        const table = body.current?.querySelector('table');
        return table ? tableToTsv(table) : '';
      }} />
    </div>
    <div ref={body} className="markdown-table-scroll" onClick={onContentClick} onAuxClick={onContentAuxClick}
      dangerouslySetInnerHTML={{ __html: html }} />
    {expanded && <ReaderDialog title={t.expandTable} onClose={() => setExpanded(false)}>
      <div ref={dialogBody} className="markdown-table-scroll" onClick={forwardLink}
        onAuxClick={event => { if (event.button === 1) forwardLink(event); }} dangerouslySetInnerHTML={{ __html: html }} />
    </ReaderDialog>}
  </div>;
});

export const MarkdownDiagramReader = memo(function MarkdownDiagramReader({ source, preferences }: {
  source: string; preferences?: MarkdownReaderPreferences;
}) {
  const t = useLabels();
  const diagram = useMarkdownDiagram(source);
  const [sourceVisible, setSourceVisible] = useState(() => preferences?.diagramSource ?? false);
  const [expanded, setExpanded] = useState(false);
  const showSource = sourceVisible || !!diagram?.error;
  return <div className="chat-code markdown-reader markdown-diagram-reader">
    <header className="chat-code__header markdown-reader-header">
      <span className="markdown-reader-title"><PhotoIcon aria-hidden="true" />Mermaid</span>
      <div className="markdown-reader-actions">
        {!diagram?.error && <ReaderAction title={showSource ? t.diagram : t.source} pressed={showSource}
          onClick={() => {
            if (preferences) preferences.diagramSource = !sourceVisible;
            setSourceVisible(!sourceVisible);
          }}>
          {showSource ? <PhotoIcon aria-hidden="true" /> : <CodeBracketIcon aria-hidden="true" />}
        </ReaderAction>}
        {diagram?.url && <ReaderAction title={t.expandDiagram} onClick={() => setExpanded(true)}>
          <ArrowsPointingOutIcon aria-hidden="true" />
        </ReaderAction>}
        <ReaderAction title={t.download} onClick={event => downloadText(event.currentTarget, source, 'diagram.mmd')}>
          <ArrowDownTrayIcon aria-hidden="true" />
        </ReaderAction>
        <ReaderCopy text={() => source} />
      </div>
    </header>
    {diagram?.error && <p role="alert">{diagram.error === 'limit' ? t.diagramLimit : t.diagramError}</p>}
    {showSource ? <pre className="markdown-code-source"><HighlightedSource source={source} language="mermaid" /></pre> :
      diagram?.url ? <img alt={t.diagram} src={diagram.url} /> : <p role="status">{t.rendering}</p>}
    {expanded && diagram?.url && <ReaderDialog title={t.expandDiagram} onClose={() => setExpanded(false)}>
      <ZoomableDiagram url={diagram.url} label={t.diagram} />
    </ReaderDialog>}
  </div>;
});
