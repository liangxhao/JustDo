import { ArrowTopRightOnSquareIcon, ChevronDownIcon, RectangleGroupIcon, ViewColumnsIcon } from '@heroicons/react/24/outline';
import { structuredPatch, type StructuredPatchHunk } from 'diff';
import { useContext, useId, useMemo, useState } from 'react';

import type { ToolPreview } from '@shared/protocol.js';
import { DiffLines } from '@/features/cowork/components/preview/file-diff-lines';
import { useLanguage } from '@/services/i18n';
import { FileScope, relativeFile } from './file-links';
import { CodeText, CopyButton } from './markdown';
import './tool-preview.css';

const languageAliases: Record<string, string> = {
  bat: 'dos', cjs: 'javascript', cs: 'csharp', html: 'xml', js: 'javascript', jsx: 'javascript',
  md: 'markdown', mjs: 'javascript', ps1: 'powershell', py: 'python', rs: 'rust', sh: 'bash',
  svg: 'xml', ts: 'typescript', tsx: 'typescript', yml: 'yaml',
};

export function toolFileLanguage(path: string) {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (name === 'dockerfile' || name === 'makefile') return name;
  const extension = /\.([a-z\d]+)$/.exec(name)?.[1];
  return extension && Object.hasOwn(languageAliases, extension) ? languageAliases[extension] : extension ?? '';
}

export function readableToolArguments(args: string | undefined, preview?: ToolPreview) {
  if (!args && !preview) return;
  try {
    const input = args ? JSON.parse(args) : {};
    if (preview?.kind === 'write') input.content = preview.content;
    if (preview?.kind === 'edit') Object.assign(input, { old_string: preview.before, new_string: preview.after });
    if (preview?.kind === 'command') input.command = preview.command;
    if (preview?.kind === 'patch') input.input = preview.content;
    return JSON.stringify(input, null, 2);
  } catch { return args; }
}

export function readableToolResult(text: string, asText: boolean) {
  if (asText || !/^\s*(?:\{|\[)/.test(text)) return { text };
  try { return { text: JSON.stringify(JSON.parse(text), null, 2), language: 'json' }; }
  catch { return { text }; }
}

const copy = {
  zh: { expand: '展开内容', collapse: '收起内容', diff: '差异视图', before: '修改前', after: '修改后',
    unified: '统一视图', split: '分栏视图', review: '在审阅中查看', added: '新增行', removed: '删除行', unchanged: '替换片段无差异',
    large: '差异较长，可展开工具参数查看完整片段。', terminal: '终端', empty: '无输出', emptyFile: '空文件' },
  en: { expand: 'Expand content', collapse: 'Collapse content', diff: 'Diff view', before: 'Before', after: 'After',
    unified: 'Unified view', split: 'Split view', review: 'View in Review', added: 'Added lines', removed: 'Removed lines', unchanged: 'The replacement is unchanged',
    large: 'This diff is too large to preview. Open Tool Input for the complete text.', terminal: 'Terminal', empty: 'No output', emptyFile: 'Empty file' },
};

export function ToolText({ text, copiedText = text, language = '', compact = false, searching = false, empty }: {
  text: string; copiedText?: string; language?: string; compact?: boolean; searching?: boolean; empty?: string;
}) {
  const t = copy[useLanguage()];
  const id = useId();
  const [open, setOpen] = useState(false);
  const long = compact && text.split('\n', 11).length > 10;
  const collapsed = long && !open && !searching;
  const shown = language ? <CodeText text={text} language={language} /> : text;
  return <div className="tool-output-bubble" data-tool-collapsed={collapsed || undefined}>
    {text ? <><pre id={id}>{shown}</pre><CopyButton text={copiedText} /></> : <p className="tool-placeholder">{empty ?? t.empty}</p>}
    {long && !searching && <button className="tool-content-toggle" type="button" aria-expanded={!collapsed} aria-controls={id}
      title={collapsed ? t.expand : t.collapse} aria-label={collapsed ? t.expand : t.collapse} onClick={() => setOpen(value => !value)}>
      <ChevronDownIcon width={14} aria-hidden="true" />
    </button>}
  </div>;
}

function EditPreview({ preview, completed }: { preview: Extract<ToolPreview, { kind: 'edit' }>; completed: boolean }) {
  const { path, before, after, applied } = preview;
  const t = copy[useLanguage()];
  const workspace = useContext(FileScope);
  const reviewPath = completed ? relativeFile(workspace, applied?.path ?? path, false) : undefined;
  const [split, setSplit] = useState(false);
  const hunks = useMemo(() => {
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
    return parts;
  }, [path, before, after, applied]);
  const lines = hunks?.flatMap(hunk => hunk.lines);
  const limit = !lines || lines.length > 600 || (hunks?.length ?? 0) > 40;
  const added = lines?.filter(line => line.startsWith('+')).length;
  const removed = lines?.filter(line => line.startsWith('-')).length;
  return <div className="edit-diff" data-mode={split ? 'split' : 'unified'} data-wrap="true">
    <header className="edit-diff__header">
      <span className="edit-diff__path" title={path}>{path}</span>
      {reviewPath && <button className="edit-diff__review" type="button" data-review-path={reviewPath}
        title={t.review} aria-label={t.review}><ArrowTopRightOnSquareIcon width={14} aria-hidden="true" /></button>}
      {!limit && !!lines.length && <div role="group" aria-label={t.diff} className="edit-diff__mode-switch">
        <button type="button" aria-label={t.unified} title={t.unified} aria-pressed={!split} onClick={() => setSplit(false)}>
          <RectangleGroupIcon width={14} aria-hidden="true" />
        </button>
        <button type="button" aria-label={t.split} title={t.split} aria-pressed={split} onClick={() => setSplit(true)}>
          <ViewColumnsIcon width={14} aria-hidden="true" />
        </button>
      </div>}
      {added !== undefined && removed !== undefined && <span className="edit-diff__stats">
        <span className="edit-diff__added" aria-label={t.added + ' ' + added}>+{added}</span>
        <span className="edit-diff__removed" aria-label={t.removed + ' ' + removed}>−{removed}</span>
      </span>}
    </header>
    {limit || !lines.length ? <p className="tool-placeholder">{limit ? t.large : t.unchanged}</p> : <>
      {split && <div className="edit-diff__split-header"><span>{t.before}</span><span>{t.after}</span></div>}
      <div className="file-code">{hunks?.map((hunk, index) => <DiffLines key={index}
        hunk={hunk} split={split} fragment />)}</div>
    </>}
  </div>;
}

export function InlineToolPreview({ preview, result, searching }: {
  preview: Exclude<ToolPreview, { kind: 'patch' }>; result?: string; searching: boolean;
}) {
  const t = copy[useLanguage()];
  if (preview.kind === 'edit') return <EditPreview preview={preview} completed={result !== undefined} />;
  if (preview.kind === 'write' && preview.applied) return <EditPreview completed={result !== undefined}
    preview={{ kind: 'edit', path: preview.path, before: '', after: preview.content, applied: preview.applied }} />;
  if (preview.kind === 'write') return <ToolText text={preview.content} language={toolFileLanguage(preview.path)}
    compact searching={searching} empty={t.emptyFile} />;
  return <section className="tool-terminal" aria-label={t.terminal}>
    <header><span aria-hidden="true"><i /><i /><i /></span>{t.terminal}</header>
    <div className="tool-terminal-command"><pre>{preview.command}</pre><CopyButton text={preview.command} /></div>
    {result !== undefined && <ToolText text={result} compact searching={searching} />}
  </section>;
}
