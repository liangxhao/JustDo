import { ArrowRightIcon, ChevronDownIcon, ChevronUpIcon, DocumentDuplicateIcon } from '@heroicons/react/24/outline';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { TurnChangedFile, TurnChangesSummary } from '@shared/cowork/turn-changes.js';
import { useLanguage } from '@/services/i18n';
import { WorkspaceFileIcon } from '../shared/file-type-icon';
import { TurnChangeCounts, TurnDiff } from '../preview/turn-review';
import { readTurnDiff, type TurnDiffState, type TurnReviewRequest } from '../preview/turn-review-request';
import './turn-changes-card.css';

const collapsedRows = 3;
const hoverDelay = 500;
type Preview = { file: TurnChangedFile; read: Promise<TurnDiffState>; style: CSSProperties };

function PreviewBody({ read }: { read: Promise<TurnDiffState> }) {
  const [diff, setDiff] = useState<TurnDiffState>();
  useEffect(() => {
    let current = true;
    void read.then(value => { if (current) setDiff(value); });
    return () => { current = false; };
  }, [read]);
  return <TurnDiff diff={diff} />;
}
const labels = {
  zh: {
    title: (count: number) => `已改动 ${count} 个文件`,
    open: '查看改动', openFile: (name: string) => `查看 ${name} 的改动`,
    more: (count: number) => `再显示 ${count} 个文件`, collapse: '收起文件列表',
  },
  en: {
    title: (count: number) => count === 1 ? '1 changed file' : `${count} changed files`,
    open: 'Review changes', openFile: (name: string) => `Review changes to ${name}`,
    more: (count: number) => count === 1 ? 'Show 1 more file' : `Show ${count} more files`, collapse: 'Show fewer files',
  },
};

export function TurnChangesCard({ sessionId, seq, open }: {
  sessionId: string; seq: number; open(request: TurnReviewRequest): void;
}) {
  const t = labels[useLanguage()];
  const [result, setResult] = useState<{ sessionId: string; seq: number; summary?: TurnChangesSummary }>();
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const placeholder = useRef<HTMLSpanElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!preview) return;
    const close = (event: Event) => {
      if (event.target instanceof Node && previewRef.current?.contains(event.target)) return;
      window.clearTimeout(timer.current);
      setPreview(undefined);
    };
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') close(event); };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', keydown);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', keydown);
    };
  }, [preview]);
  useEffect(() => {
    const target = placeholder.current;
    if (!target) return;
    let current = true;
    const observer = new IntersectionObserver(entries => {
      if (!current || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const finish = (summary?: TurnChangesSummary) => { if (current) setResult({ sessionId, seq, summary }); };
      void window.harness.reviewTurn(sessionId, seq).then(
        value => finish(value && 'summary' in value ? value.summary : undefined), () => finish());
    });
    observer.observe(target);
    return () => { current = false; observer.disconnect(); };
  }, [sessionId, seq]);
  const loaded = result?.sessionId === sessionId && result.seq === seq ? result : undefined;
  if (!loaded) return <span ref={placeholder} className="chat-turn-change-placeholder" aria-hidden="true" />;
  const summary = loaded.summary;
  const first = summary?.files[0];
  if (!summary || !first) return null;
  const remaining = summary.files.length - collapsedRows;
  const title = t.title(summary.files.length);
  const clear = () => window.clearTimeout(timer.current);
  function previewHandlers(file: TurnChangedFile) {
    function show(anchor: HTMLButtonElement) {
      clear();
      if (preview?.file.index === file.index) return;
      setPreview(undefined);
      timer.current = window.setTimeout(() => {
        if (!anchor.isConnected || !card.current) return;
        const { top, bottom } = anchor.getBoundingClientRect();
        const { left, width } = card.current.getBoundingClientRect();
        const below = window.innerHeight - bottom;
        const above = top > below && below < 230;
        const style = { left, width, maxHeight: Math.min(320, (above ? top : below) - 4),
          ...(above ? { bottom: window.innerHeight - top } : { top: bottom }) };
        setPreview({ file, style, read: readTurnDiff(sessionId, seq, file.index) });
      }, hoverDelay);
    }
    return {
      onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => {
        if (event.pointerType !== 'touch') show(event.currentTarget);
      },
      onPointerLeave: hide, onFocus: (event: React.FocusEvent<HTMLButtonElement>) => show(event.currentTarget), onBlur: hide,
    };
  }
  function hide() {
    clear();
    timer.current = window.setTimeout(() => setPreview(undefined), 120);
  }
  const review = (index: number) => {
    clear();
    open({ seq, summary, index, prefetched: preview?.file.index === index ? preview.read : undefined });
    setPreview(undefined);
  };
  return <section ref={card} className="chat-turn-changes" data-turn-changes={seq} aria-label={title}>
    <header className="chat-turn-change-heading">
      <DocumentDuplicateIcon className="chat-turn-change-icon" aria-hidden="true" />
      <strong>{title}</strong>
      <button type="button" className="chat-turn-change-review" onClick={() => review(first.index)}>
        {t.open}<ArrowRightIcon aria-hidden="true" />
      </button>
    </header>
    <ul>
      {(expanded ? summary.files : summary.files.slice(0, collapsedRows)).map(file => <li key={file.index}>
        <button type="button" className="chat-turn-change-row" title={file.path} {...previewHandlers(file)} data-turn-change-index={file.index}
          aria-label={t.openFile(file.path)} onClick={() => review(file.index)}>
          <WorkspaceFileIcon name={file.path} />
          <span className="chat-turn-change-path">{file.path}</span><TurnChangeCounts file={file} />
        </button>
      </li>)}
    </ul>
    {remaining > 0 && <button type="button" className="chat-turn-change-toggle"
      aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? t.collapse : t.more(remaining)}{expanded ? <ChevronUpIcon aria-hidden="true" /> : <ChevronDownIcon aria-hidden="true" />}
    </button>}
    {preview && createPortal(<div ref={previewRef} className="file-panel chat-turn-change-preview" data-turn-change-preview
      style={preview.style} onPointerEnter={clear} onPointerLeave={hide}>
      <span className="chat-turn-change-preview-path" title={preview.file.path}>{preview.file.path}</span>
      <div className="turn-review-content"><PreviewBody key={preview.file.index} read={preview.read} /></div>
    </div>, document.body)}
  </section>;
}
