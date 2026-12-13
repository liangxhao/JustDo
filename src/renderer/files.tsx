import './files.css';

import {
  ArrowPathIcon, Bars3BottomLeftIcon, ChevronRightIcon, ClipboardDocumentIcon, DocumentTextIcon,
  FolderIcon, FolderOpenIcon, PhotoIcon, ViewColumnsIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { formatPatch, structuredPatch, type StructuredPatchHunk } from 'diff';
import { Fragment, memo, useEffect, useMemo, useState } from 'react';

import type { FileChange } from '../files.js';
import { FileActions } from './file-actions';
import { useLanguage } from './i18n';

const labels = {
  zh: {
    refresh: '刷新', loading: '加载中…', empty: '没有可显示的文件', close: '关闭预览',
    unavailable: '无法读取，请刷新或重新连接工作目录。', limit: '目录过大或层级过深，仅显示部分条目。',
    binary: '无法预览此文件类型。', large: '文件过大，无法预览。', blank: '空文件',
    scope: '自连接目录以来的变更，包含其他程序的改动。', omitted: '部分文件过大、不可读或超出扫描范围。',
    filter: '筛选文件路径', wrap: '自动换行', split: '并排比较', unchanged: '暂无文件变更',
    nothing: '没有匹配文件', added: '新增', deleted: '删除', modified: '修改', copy: '复制差异',
    copied: '已复制', failed: '复制失败', limitDiff: '差异过大，已省略对比。', noEnd: '文件末尾无换行',
  },
  en: {
    refresh: 'Refresh', loading: 'Loading…', empty: 'No files to display', close: 'Close preview',
    unavailable: 'Unable to read. Refresh or reconnect the folder.', limit: 'Some items exceed the folder size or depth limit.',
    binary: 'Preview unavailable for this file type.', large: 'File is too large to preview.', blank: 'Empty file',
    scope: 'Changes since connecting the folder, including edits from other apps.', omitted: 'Some files were large, unreadable or outside the scan limit.',
    filter: 'Filter by path', wrap: 'Wrap lines', split: 'Compare side by side', unchanged: 'No file changes',
    nothing: 'No matching files', added: 'Added', deleted: 'Deleted', modified: 'Modified', copy: 'Copy diff',
    copied: 'Copied', failed: 'Copy failed', limitDiff: 'Diff too large to display.', noEnd: 'No newline at end of file',
  },
};

interface Source { workspace: string; path: string; revision: number }

function useRead<T>({ workspace, path, revision }: Source, read: (workspace: string, path: string) => Promise<T | null>) {
  const [data, setData] = useState<T | null>();
  useEffect(() => {
    let current = true;
    void read(workspace, path).catch(() => null).then(value => {
      if (current) setData(value);
    });
    return () => { current = false; };
  }, [workspace, path, revision, read]);
  return data;
}

type Branch = Source & { selected: string; select: (path: string) => void };

function Directory(props: Branch) {
  const t = labels[useLanguage()];
  const [expanded, setExpanded] = useState<string[]>([]);
  const page = useRead(props, window.harness.files.list);
  if (!page) return <p>{page === null ? t.unavailable : t.loading}</p>;
  const depth = props.path ? props.path.split('/').length : 0;
  return <>
    {!page.entries.length && !page.limited && <p>{t.empty}</p>}
    {page.entries.map(({ name, directory }) => {
      const path = props.path ? props.path + '/' + name : name;
      const open = expanded.includes(path);
      const Icon = directory ? open ? FolderOpenIcon : FolderIcon :
        /\.(?:png|jpe?g|webp)$/i.test(name) ? PhotoIcon : DocumentTextIcon;
      return <Fragment key={path}>
        <button className="file-entry" style={{ paddingLeft: 8 + depth * 16 + (directory ? 0 : 18) }}
          data-directory={directory ? path : undefined} data-file={directory ? undefined : path}
          title={path} aria-expanded={directory ? open : undefined} aria-current={props.selected === path}
          onClick={() => directory ? setExpanded(open ? expanded.filter(key => key !== path) : [...expanded, path]) :
            props.select(path)}>
          {directory && <ChevronRightIcon className="file-arrow" />}<Icon /><span>{name}</span>
        </button>
        {directory && open && <Directory {...props} path={path} />}
      </Fragment>;
    })}
    {page.limited && <p>{t.limit}</p>}
  </>;
}

function Preview({ done, viewed, ...source }: Source & { done(next: string): void; viewed(path: string): void }) {
  const t = labels[useLanguage()];
  const data = useRead(source, window.harness.files.preview);
  useEffect(() => {
    if (data?.type === 'text' || data?.type === 'image') viewed(source.path);
  }, [data, viewed, source.path]);
  if (!data) return <p>{data === null ? t.unavailable : t.loading}</p>;
  return <>
    <FileActions file={data} workspace={source.workspace} path={source.path} done={done} />
    {data.type === 'image' ? <img src={data.url} alt={source.path} /> :
      data.type === 'text' && data.text ? <pre id="file-text">{data.text}</pre> :
      <p>{data.type === 'text' ? t.blank : t[data.type]}</p>}
  </>;
}

interface ExplorerProps {
  workspace: string;
  request?: { path: string };
  viewed(path: string): void;
  forget(path: string): void;
}

const Explorer = memo(function Explorer({ workspace, request, viewed, forget }: ExplorerProps) {
  const t = labels[useLanguage()];
  const [revision, refresh] = useState(0);
  const [selected, select] = useState('');
  useEffect(() => {
    if (request) { select(request.path); refresh(current => current + 1); }
  }, [request]);
  return <section className="file-panel">
    <div className="file-toolbar">
      <FolderOpenIcon /><strong title={workspace}>{workspace}</strong>
      <button id="files-refresh" aria-label={t.refresh} title={t.refresh}
        onClick={() => refresh(revision + 1)}><ArrowPathIcon /></button>
    </div>
    <div className="file-browser">
      <div className="file-tree">
        <Directory workspace={workspace} revision={revision} path="" selected={selected} select={select} />
      </div>
      {selected && <div className="file-preview">
        <div className="file-toolbar">
          <DocumentTextIcon /><strong title={selected}>{selected}</strong>
          <button title={t.close} aria-label={t.close} onClick={() => select('')}><XMarkIcon /></button>
        </div>
        <div key={selected + ':' + revision} className="file-content"><Preview workspace={workspace} revision={revision}
          path={selected} viewed={viewed} done={path => {
            if (selected !== path) forget(selected);
            select(path);
            refresh(revision + 1);
          }} /></div>
      </div>}
    </div>
  </section>;
});

export function Files({ workspace, ...props }: Omit<ExplorerProps, 'workspace'> & { workspace?: string }) {
  return workspace ? <Explorer {...props} workspace={workspace} key={workspace} /> : null;
}

function patchFor({ path, before, after, status }: FileChange, t: typeof labels.zh) {
  if (before === undefined || after === undefined) return t.binary;
  if (!before && !after) return t.blank;
  if (before.split('\n', 10001).length > 10000 || after.split('\n', 10001).length > 10000) return t.limitDiff;
  const patch = structuredPatch(status === 'added' ? '/dev/null' : 'a/' + path,
    status === 'deleted' ? '/dev/null' : 'b/' + path, before, after, undefined, undefined,
    { context: 3, timeout: 80, maxEditLength: 1500 });
  if (!patch || patch.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0) > 2000) return t.limitDiff;
  return patch;
}

function Hunk({ hunk, split }: { hunk: StructuredPatchHunk; split: boolean }) {
  const t = labels[useLanguage()];
  let left = hunk.oldStart;
  let right = hunk.newStart;
  const lines = hunk.lines.flatMap((line, index) => {
    const sign = line[0];
    if (sign === '\\') return [];
    return [{
      old: sign === '+' ? undefined : left++,
      next: sign === '-' ? undefined : right++,
      sign, text: line.slice(1), noEnd: hunk.lines[index + 1]?.startsWith('\\'),
    }];
  });
  const cell = (line: typeof lines[number], side?: 'old' | 'next') =>
    <div className="file-line" data-sign={line.sign}>
      {side !== 'next' && <i>{line.old}</i>}{side !== 'old' && <i>{line.next}</i>}
      <b>{line.sign}</b><code>{line.text}{line.noEnd && <small>{t.noEnd}</small>}</code>
    </div>;
  // Pair adjacent replacements. Keep the original sequence in unified mode.
  const rows = [];
  for (let i = 0; i < lines.length;) {
    if (!split || !['-', '+'].includes(lines[i].sign)) {
      const line = lines[i];
      rows.push(<div className="file-pair" key={i++}>
        {split ? <>{cell(line, 'old')}{cell(line, 'next')}</> : cell(line)}
      </div>);
      continue;
    }
    const start = i;
    while (lines[i]?.sign === '-') i++;
    const middle = i;
    while (lines[i]?.sign === '+') i++;
    for (let j = 0; j < Math.max(middle - start, i - middle); j++) {
      rows.push(<div className="file-pair" key={start + j}>
        {start + j < middle ? cell(lines[start + j], 'old') : <div />}
        {middle + j < i ? cell(lines[middle + j], 'next') : <div />}
      </div>);
    }
  }
  return <>
    <div className="file-hunk">@@ -{hunk.oldStart - Number(!hunk.oldLines)},{hunk.oldLines}
      {' +'}{hunk.newStart - Number(!hunk.newLines)},{hunk.newLines} @@</div>
    {rows}
  </>;
}

function Difference({ change, split, wrap }: { change: FileChange; split: boolean; wrap: boolean }) {
  const t = labels[useLanguage()];
  const patch = useMemo(() => patchFor(change, t), [change, t]);
  const [notice, setNotice] = useState('');
  if (typeof patch === 'string') return <p>{patch}</p>;
  return <div id="review-diff" data-mode={split ? 'split' : 'unified'} data-wrap={wrap}>
    <div className="file-toolbar">
      <span role="status">{notice}</span>
      <button title={t.copy} aria-label={t.copy} onClick={async () => {
        try {
          // formatPatch adjusts the start lines of empty ranges in place.
          await navigator.clipboard.writeText(formatPatch(structuredClone(patch)));
          setNotice(t.copied);
        } catch { setNotice(t.failed); }
      }}><ClipboardDocumentIcon />{t.copy}</button>
    </div>
    <div className="file-code"><div>{patch.hunks.map((hunk, i) =>
      <Hunk key={i} hunk={hunk} split={split} />)}</div></div>
  </div>;
}

const Changes = memo(function Changes({ workspace }: { workspace: string }) {
  const t = labels[useLanguage()];
  const [revision, refresh] = useState(0);
  const [filter, setFilter] = useState('');
  const [selected, select] = useState('');
  const [split, setSplit] = useState(false);
  const [wrap, setWrap] = useState(true);
  const result = useRead({ workspace, revision, path: '' }, window.harness.files.review);
  const query = filter.trim().toLowerCase();
  const visible = result?.changes.filter(change => change.path.toLowerCase().includes(query));
  return <section className="file-panel">
    <div className="file-toolbar">
      <input type="search" id="review-filter" aria-label={t.filter} placeholder={t.filter}
        value={filter} onChange={event => setFilter(event.target.value)} />
      <span>{visible?.length}</span>
      <button title={t.wrap} aria-label={t.wrap} aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        <Bars3BottomLeftIcon /></button>
      <button id="review-split" title={t.split} aria-label={t.split} aria-pressed={split}
        onClick={() => setSplit(!split)}><ViewColumnsIcon /></button>
      <button id="review-refresh" title={t.refresh} aria-label={t.refresh}
        onClick={() => refresh(revision + 1)}><ArrowPathIcon /></button>
    </div>
    <p>{t.scope}{result?.limited && ' ' + t.omitted}</p>
    <div className="file-changes">
      {!result && <p>{result === null ? t.unavailable : t.loading}</p>}
      {visible?.length === 0 && <p>{query ? t.nothing : t.unchanged}</p>}
      {visible?.map(change => {
        const open = selected === change.path;
        return <div key={change.path} className="file-change">
          <button data-change={change.path} data-status={change.status} title={change.path} aria-expanded={open}
            onClick={() => select(open ? '' : change.path)}>
            <ChevronRightIcon className="file-arrow" /><span>{change.path}</span><b>{t[change.status]}</b>
          </button>
          {open && <Difference key={revision} change={change} split={split} wrap={wrap} />}
        </div>;
      })}
    </div>
  </section>;
});

export function Review({ workspace }: { workspace?: string }) {
  return workspace ? <Changes workspace={workspace} key={workspace} /> : null;
}
