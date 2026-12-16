import { ArrowDownTrayIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { structuredPatch, type StructuredPatchHunk } from 'diff';
import { Fragment, useContext, useId, useMemo, useState, type ReactNode } from 'react';

import type { ToolPreview } from '@shared/protocol.js';
import { DiffLines } from '@/features/cowork/components/preview/file-diff-lines';
import { useLanguage } from '@/services/i18n';
import { downloadText } from '@/shared/dom/download-text';
import { EditDiffHunk } from './edit-diff-monaco';
import { FileScope, relativeFile } from './file-links';
import { CodeText, CopyButton } from './markdown';
import { useToolDiffMode } from './tool-diff-mode';
import { boundToolDiffs, outputPageChars, outputPageRanges, patchToolView,
  terminalDisplay, toolFileLanguage, type ToolDiffView, writePreviewLanguage } from './tool-reader-data';
import './tool-preview.css';

const copy = {
  zh: { expand: '展开内容', collapse: '收起内容', diff: '差异视图', before: '修改前', after: '修改后',
    unified: '统一视图', split: '分栏视图', review: '在审阅中查看', added: '新增行', removed: '删除行', unchanged: '替换片段无差异',
    large: '差异较长，可展开工具参数查看完整片段。', clipped: '部分差异行已省略',
    omitted: (count: number) => `已省略 ${count} 个差异块`, terminal: '终端', empty: '无输出', emptyFile: '空文件',
    previous: '上一页', next: '下一页', download: '下载完整内容', add: '新增', update: '修改', delete: '删除', move: '移动' },
  en: { expand: 'Expand content', collapse: 'Collapse content', diff: 'Diff view', before: 'Before', after: 'After',
    unified: 'Unified view', split: 'Split view', review: 'View in Review', added: 'Added lines', removed: 'Removed lines', unchanged: 'The replacement is unchanged',
    large: 'This diff is too large to preview. Open Tool Input for the complete text.', clipped: 'Some diff lines were omitted',
    omitted: (count: number) => `${count} diff ${count === 1 ? 'hunk' : 'hunks'} omitted`, terminal: 'Terminal', empty: 'No output', emptyFile: 'Empty file',
    previous: 'Previous page', next: 'Next page', download: 'Download full content', add: 'Add', update: 'Update', delete: 'Delete', move: 'Move' },
};

function styledTerminalPage({ text, spans }: ReturnType<typeof terminalDisplay>, start: number, end: number) {
  const segments: ReactNode[] = [];
  let cursor = start;
  for (const span of spans) {
    if (span.end <= start) continue;
    if (span.start >= end) break;
    const from = Math.max(span.start, start);
    const to = Math.min(span.end, end);
    if (cursor < from) segments.push(text.slice(cursor, from));
    segments.push(<span key={span.start} style={{ color: span.color, fontWeight: span.bold ? 'bold' : undefined }}>
      {text.slice(from, to)}
    </span>);
    cursor = to;
  }
  if (cursor < end) segments.push(text.slice(cursor, end));
  return segments;
}

export function ToolText({ text, copiedText = text, language = '', compact = false, searching = false, terminal = false,
  editor = false, empty }: {
  text: string; copiedText?: string; language?: string; compact?: boolean; searching?: boolean; terminal?: boolean;
  editor?: boolean; empty?: string;
}) {
  const t = copy[useLanguage()];
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const styled = useMemo(() => terminal ? terminalDisplay(text) : undefined, [terminal, text]);
  const display = styled?.text ?? text;
  const pages = useMemo(() => outputPageRanges(display), [display]);
  const page = Math.min(pageIndex, pages.length - 1);
  // The existing chat finder matches the rendered transcript. Keep each
  // result searchable in full while it temporarily expands tool details.
  const [start, end] = searching ? [0, display.length] : pages[page];
  const long = compact && display.split('\n', 11).length > 10;
  const collapsed = long && !open && !searching;
  const selected = display.slice(start, end);
  const shown = styled ? styledTerminalPage(styled, start, end) :
    language && selected.length <= outputPageChars ? <CodeText text={selected} language={language} /> : selected;
  const lineNumbers = useMemo(() => {
    if (!editor || !selected || searching) return;
    const first = (display.slice(0, start).match(/\r\n?|\n/g)?.length ?? 0) + 1;
    const lines = Math.max(1, (selected.match(/\r\n?|\n/g)?.length ?? 0) + Number(!/[\r\n]$/.test(selected)));
    return Array.from({ length: collapsed ? Math.min(lines, 10) : lines }, (_, index) => first + index).join('\n');
  }, [editor, selected, searching, display, start, collapsed]);
  return <div className="tool-output-bubble" data-tool-collapsed={collapsed || undefined}
    data-tool-terminal={terminal || undefined} data-tool-editor={editor || undefined}>
    {text ? <>
      {display ? <pre id={id} key={searching ? 'search' : page}>
        {lineNumbers && <span className="tool-output-code-gutter" data-line-numbers={lineNumbers} aria-hidden="true" />}
        {shown}
      </pre> : <p className="tool-placeholder">{empty ?? t.empty}</p>}
      <CopyButton text={copiedText} />
    </> : <p className="tool-placeholder">{empty ?? t.empty}</p>}
    {long && !searching && <button className="tool-content-toggle" type="button" aria-expanded={!collapsed} aria-controls={id}
      title={collapsed ? t.expand : t.collapse} aria-label={collapsed ? t.expand : t.collapse} onClick={() => setOpen(value => !value)}>
      <ChevronDownIcon width={14} aria-hidden="true" />
    </button>}
    {pages.length > 1 && !collapsed && !searching && <div className="tool-output-actions">
      <button type="button" title={t.download} aria-label={t.download}
        onClick={event => downloadText(event.currentTarget, copiedText, 'tool-output.txt')}>
        <ArrowDownTrayIcon width={14} aria-hidden="true" />
      </button>
      <button type="button" title={t.previous} aria-label={t.previous} disabled={page === 0} onClick={() => setPageIndex(page - 1)}>
        <ChevronLeftIcon width={14} aria-hidden="true" />
      </button>
      <span aria-live="polite">{page + 1} / {pages.length}</span>
      <button type="button" title={t.next} aria-label={t.next} disabled={page === pages.length - 1} onClick={() => setPageIndex(page + 1)}>
        <ChevronRightIcon width={14} aria-hidden="true" />
      </button>
    </div>}
  </div>;
}

function ReviewButton({ path, label }: { path: string; label: string }) {
  return <button className="edit-diff__review" type="button" data-review-path={path} title={label} aria-label={label}>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M13 5h6v6m0-6-8 8M17 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5" />
    </svg>
  </button>;
}

function FileDiff({
  path, displayPath = path, view, reviewPath, operation, empty, patch = false, searching,
  split, setSplit, collapsible = false,
}: {
  path: string; view?: ToolDiffView;
  reviewPath?: string; operation?: string; empty?: string; patch?: boolean; searching: boolean;
  displayPath?: string; split: boolean; setSplit: (split: boolean) => void; collapsible?: boolean;
}) {
  const t = copy[useLanguage()];
  const [expanded, setExpanded] = useState(true);
  const mode = split ? 'split' : 'unified';
  const controls = <>
    <span className="edit-diff__file-title">
      {collapsible && <svg className="edit-diff__file-chevron" viewBox="0 0 12 12" aria-hidden="true">
        <path d="m4 2 4 4-4 4" />
      </svg>}
      {operation && <span className="edit-diff__operation">{operation}</span>}
      <span className="edit-diff__path" title={displayPath}>{displayPath}</span>
    </span>
    {reviewPath && <ReviewButton path={reviewPath} label={t.review} />}
    {!!view?.hunks.length && <span role="group" aria-label={t.diff} className="edit-diff__mode-switch">
      {(['unified', 'split'] as const).map(candidate => <button type="button" key={candidate}
        aria-label={t[candidate]} title={t[candidate]} aria-pressed={mode === candidate} onClick={() => setSplit(candidate === 'split')}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d={candidate === 'unified' ? 'M7 10h10m-10 4h10' : 'M12 5v14m-6-9h3m6 0h3m-12 4h3m6 0h3'} />
        </svg>
      </button>)}
    </span>}
    {view && !!(view.hunks.length || view.omittedHunks) && <span className="edit-diff__stats">
      <span className="edit-diff__added" aria-label={t.added + ' ' + view.added}>+{view.added}</span>
      <span className="edit-diff__removed" aria-label={t.removed + ' ' + view.removed}>−{view.removed}</span>
    </span>}
  </>;
  const body = !view || (!view.hunks.length && !view.omittedHunks) ?
    <p className="tool-placeholder">{view ? empty : t.large}</p> :
    <div className="file-code">
      {split && !!view.hunks.length && <div className="edit-diff__split-header"><span>{t.before}</span><span>{t.after}</span></div>}
      {view.hunks.map((hunk, index) => <Fragment key={index}>
        {view.anchors[index] && <div className="file-hunk">@@ {view.anchors[index]}</div>}
        {hunk.omittedAt === undefined ?
          <EditDiffHunk hunk={hunk} split={split} patch={patch} searching={searching}
            path={path} beforeLabel={t.before} afterLabel={t.after}>
            <DiffLines hunk={hunk} split={split} fragment />
          </EditDiffHunk> :
          <div className="edit-diff__fallback">
            <DiffLines hunk={{ ...hunk, lines: hunk.lines.slice(0, hunk.omittedAt) }} split={split} fragment />
            <div className="file-hunk edit-diff__omitted">⋯ {t.clipped}</div>
            <DiffLines hunk={{ ...hunk, lines: hunk.lines.slice(hunk.omittedAt) }} split={split} fragment />
          </div>}
      </Fragment>)}
      {view.omittedHunks > 0 && <div className="file-hunk edit-diff__omitted">{t.omitted(view.omittedHunks)}</div>}
    </div>;
  if (!collapsible) return <div className="edit-diff" data-mode={mode}>
    <header className="edit-diff__header">{controls}</header>{body}
  </div>;

  const open = expanded || searching;
  return <details className="edit-diff" data-mode={mode} data-patch-file="" open={open}>
    <summary className="edit-diff__header edit-diff__file-header" onClick={event => {
      event.preventDefault();
      if (!searching && !(event.target as Element).closest('button')) setExpanded(current => !current);
    }}>{controls}</summary>
    {open && body}
  </details>;
}

function EditPreview({ preview, completed, searching, toolIdentity }: {
  preview: Extract<ToolPreview, { kind: 'edit' }>; completed: boolean; searching: boolean; toolIdentity: string;
}) {
  const { path, before, after, applied } = preview;
  const t = copy[useLanguage()];
  const { split, setSplit } = useToolDiffMode(toolIdentity);
  const workspace = useContext(FileScope);
  const filePath = applied?.path ?? path;
  const reviewPath = completed ? relativeFile(workspace, filePath, false) : undefined;
  const view = useMemo(() => {
    const until = performance.now() + 60;
    const parts: StructuredPatchHunk[] = [];
    for (const fragment of applied?.fragments ?? [{ before, after }]) {
      const timeout = until - performance.now();
      if (timeout <= 0 || fragment.before.split('\n', 10001).length > 10000 ||
          fragment.after.split('\n', 10001).length > 10000) return;
      const patch = structuredPatch(path, path, fragment.before, fragment.after, undefined, undefined,
        { context: 3, timeout, maxEditLength: 1200 });
      if (!patch) return;
      parts.push(...patch.hunks);
    }
    return boundToolDiffs([{ hunks: parts }])[0];
  }, [path, before, after, applied]);
  return <FileDiff path={filePath} displayPath={path} reviewPath={reviewPath} view={view} empty={t.unchanged}
    searching={searching} split={split} setSplit={setSplit} />;
}

function PatchPreview({ content, completed, searching, toolIdentity }: {
  content: string; completed: boolean; searching: boolean; toolIdentity: string;
}) {
  const t = copy[useLanguage()];
  const { split, setSplit } = useToolDiffMode(toolIdentity);
  const workspace = useContext(FileScope);
  const view = useMemo(() => patchToolView(content), [content]);
  if (!view) return null;
  if ('limited' in view) return <div className="edit-diff"><p className="tool-placeholder">{t.large}</p></div>;
  const collapsible = view.files.filter(file => file.hunks.length || file.omittedHunks).length > 1;
  return <div className="patch-diff-files">{view.files.map((file, index) => {
    const path = file.moveTo ?? file.path;
    const label = file.moveTo ? file.path + ' → ' + file.moveTo : file.path;
    const operation = t[file.moveTo ? 'move' : file.kind];
    const removed = file.kind === 'delete';
    const reviewPath = completed && !removed ? relativeFile(workspace, path, false) : undefined;
    if (!file.hunks.length && !file.omittedHunks) return <div key={index} className="file-patch-card" data-removed={removed || undefined}>
      <span className="file-patch-card__icon" aria-hidden="true"><svg viewBox="0 0 24 24">
        <path d="M6 3h7l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM13 3v5h5" />
        <path d={removed ? 'M9 14h5' : file.moveTo ? 'M8 14h8m-3-3 3 3-3 3' : 'M9 14h5m-2.5-2.5v5'} />
      </svg></span>
      <span className="file-patch-card__operation">{operation}</span>
      <span className="file-patch-card__path">{removed ? <s>{label}</s> : label}</span>
      {reviewPath && <ReviewButton path={reviewPath} label={t.review} />}
    </div>;
    return <FileDiff key={index} path={path} displayPath={label} operation={operation} reviewPath={reviewPath}
      view={file} patch searching={searching}
      split={split} setSplit={setSplit} collapsible={collapsible} />;
  })}</div>;
}

export function InlineToolPreview({ preview, result, searching, toolIdentity }: {
  preview: ToolPreview; result?: string; searching: boolean; toolIdentity: string;
}) {
  const t = copy[useLanguage()];
  if (preview.kind === 'patch') return <PatchPreview content={preview.content} completed={result !== undefined}
    searching={searching} toolIdentity={toolIdentity} />;
  if (preview.kind === 'edit') return <EditPreview preview={preview} completed={result !== undefined}
    searching={searching} toolIdentity={toolIdentity} />;
  if (preview.kind === 'write' && preview.applied) return <EditPreview completed={result !== undefined}
    searching={searching} toolIdentity={toolIdentity}
    preview={{ kind: 'edit', path: preview.path, before: '', after: preview.content, applied: preview.applied }} />;
  if (preview.kind === 'write') {
    const language = writePreviewLanguage(preview.path);
    return <ToolText text={preview.content} language={language ?? toolFileLanguage(preview.path)}
      editor={language !== undefined} compact searching={searching} empty={t.emptyFile} />;
  }
  return <section className="tool-terminal" aria-label={t.terminal}>
    <header><span aria-hidden="true"><i /><i /><i /></span>{t.terminal}</header>
    <div className="tool-terminal-command"><pre>{preview.command}</pre><CopyButton text={preview.command} /></div>
    {result !== undefined && <ToolText text={result} terminal compact searching={searching} />}
  </section>;
}
