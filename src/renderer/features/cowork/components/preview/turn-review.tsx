import { Bars3BottomLeftIcon, FolderOpenIcon, ViewColumnsIcon } from '@heroicons/react/24/outline';
import { useEffect, useMemo, useState } from 'react';

import type { TurnChangedFile } from '@shared/cowork/turn-changes.js';
import { useLanguage } from '@/services/i18n';
import { DiffLines } from './file-diff-lines';
import { readTurnDiff, type TurnDiffState, type TurnReviewRequest } from './turn-review-request';
import './turn-review.css';

const labels = {
  zh: {
    select: '选择改动文件', split: '并排对比', wrap: '自动换行', open: '打开当前文件',
    loading: '正在加载差异…', unavailable: '本轮差异已不可用。', failed: '无法读取本轮差异。', retry: '重试',
    binary: '二进制文件', oversized: '文件过大，无法比较。', empty: '没有文本差异。',
    coarse: '对比超时，显示整份文件的替换。', added: '本轮新增文件。', deleted: '本轮删除文件。',
    limited: '其余改动行已省略。',
  },
  en: {
    select: 'Choose a changed file', split: 'Side-by-side view', wrap: 'Wrap lines', open: 'Open current file',
    loading: 'Loading diff…', unavailable: 'The diff for this turn is unavailable.', failed: 'Could not load the diff.', retry: 'Retry',
    binary: 'Binary file', oversized: 'This file is too large to compare.', empty: 'No text differences.',
    coarse: 'Comparison timed out. Showing the whole file as replaced.', added: 'File added in this turn.', deleted: 'File deleted in this turn.',
    limited: 'Remaining lines are omitted.',
  },
};

const previewLineLimit = 5_000;

export function TurnChangeCounts({ file }: { file: TurnChangedFile }) {
  const t = labels[useLanguage()];
  if (file.binary || file.oversized) {
    return <span className="turn-change-counts">{file.binary ? t.binary : t.oversized}</span>;
  }
  return <span className="turn-change-counts">
    <span data-added={file.added}>+{file.added}</span><span data-deleted={file.deleted}>−{file.deleted}</span>
  </span>;
}

export function TurnReview({ sessionId, request, active, onOpenFile }: {
  sessionId: string; request: TurnReviewRequest; active: boolean;
  onOpenFile(path: string): void;
}) {
  const t = labels[useLanguage()];
  const { seq, summary } = request;
  const [selection, select] = useState<{ request: TurnReviewRequest; index: number }>();
  const [split, setSplit] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [result, setResult] = useState<{ index: number; diff: TurnDiffState }>();
  const [retryRequest, retryWithoutPreview] = useState<TurnReviewRequest>();
  const index = selection?.request === request ? selection.index : request.index;
  const file = summary.files.find(file => file.index === index);
  const diff = result?.index === index ? result.diff : undefined;
  const prefetched = request !== retryRequest && request.index === index ? request.prefetched : undefined;

  useEffect(() => {
    if (!active || !file || diff !== undefined) return;
    let current = true;
    void (prefetched ?? readTurnDiff(sessionId, seq, index)).then(diff => {
      if (current) setResult({ index, diff });
    });
    return () => { current = false; };
  }, [active, diff, file, index, prefetched, seq, sessionId]);

  const retry = () => { retryWithoutPreview(request); setResult(undefined); };
  const textDiff = diff && diff !== 'error' && diff.kind === 'text' ? diff : undefined;
  return <section className="file-panel turn-review" data-turn-review={seq}>
    <div className="file-toolbar">
      <select aria-label={t.select} title={file?.path} data-turn-review-file value={file?.index ?? ''}
        onChange={event => select({ request, index: Number(event.currentTarget.value) })}>
        {summary.files.map(entry => <option key={entry.index} value={entry.index}>{entry.path}</option>)}
      </select>
      {file && <TurnChangeCounts file={file} />}
      <button type="button" title={t.split} aria-label={t.split} aria-pressed={split}
        data-turn-review-mode="split" onClick={() => setSplit(value => !value)}><ViewColumnsIcon /></button>
      <button type="button" title={t.wrap} aria-label={t.wrap} aria-pressed={wrap}
        onClick={() => setWrap(value => !value)}><Bars3BottomLeftIcon /></button>
      {file && textDiff?.after !== false && <button type="button" title={t.open} aria-label={t.open}
        onClick={() => onOpenFile(file.path)}><FolderOpenIcon /></button>}
    </div>
    <div className="turn-review-content"><TurnDiff diff={diff} split={split} wrap={wrap} retry={retry} /></div>
  </section>;
}

export function TurnDiff({ diff, split = false, wrap = false, retry }: {
  diff?: TurnDiffState; split?: boolean; wrap?: boolean; retry?(): void;
}) {
  const t = labels[useLanguage()];
  const textDiff = diff && diff !== 'error' && diff.kind === 'text' ? diff : undefined;
  const useSplit = split && !!textDiff?.before && !!textDiff.after;
  const displayed = useMemo(() => {
    let lines = previewLineLimit;
    const hunks = [];
    for (const hunk of textDiff?.hunks ?? []) {
      if (!lines) return { hunks, limited: true };
      const count = hunk.lines.length;
      hunks.push(count <= lines ? hunk : { ...hunk, lines: hunk.lines.slice(0, lines) });
      if (count > lines) return { hunks, limited: true };
      lines -= count;
    }
    return { hunks, limited: false };
  }, [textDiff]);

  return <>
      {diff === undefined && <p role="status">{t.loading}</p>}
      {diff === null && <p>{t.unavailable}</p>}
      {diff === 'error' && <p role="alert">{t.failed}{retry && <> <button type="button" onClick={retry}>{t.retry}</button></>}</p>}
      {diff && diff !== 'error' && diff.kind !== 'text' && <p>{t[diff.kind]}</p>}
      {textDiff && <div data-turn-review-diff data-mode={useSplit ? 'split' : 'unified'} data-wrap={wrap}>
        {(!textDiff.before || !textDiff.after) && <p>{textDiff.before ? t.deleted : t.added}</p>}
        {textDiff.coarse && <p>{t.coarse}</p>}
        {!displayed.hunks.length ? <p>{t.empty}</p> : <div className="file-code"><div>
          {displayed.hunks.map((hunk, position) => <DiffLines key={position} hunk={hunk} split={useSplit} />)}
        </div></div>}
        {displayed.limited && <p>{t.limited}</p>}
      </div>}
  </>;
}
