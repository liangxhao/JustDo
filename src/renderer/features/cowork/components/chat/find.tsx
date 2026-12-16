import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDownIcon, ChevronUpIcon, MagnifyingGlassIcon, XMarkIcon,
} from '@heroicons/react/24/outline';

import { keyBinding } from '@shared/app/shortcuts.js';
import { useLanguage } from '@/services/i18n';
import { usePreferences } from '@/services/rendererPreferences';
import { clearMonacoDiffSearch, revealMonacoDiff } from './edit-diff-monaco';

const labels = {
  zh: {
    find: '在当前对话中查找', previous: '上一处', next: '下一处', close: '关闭查找',
    exact: '区分大小写', expand: '展开全部处理过程', collapse: '收起全部处理过程',
    none: '无匹配', hint: '查找时暂时展开思考和工具详情',
  },
  en: {
    find: 'Find in this chat', previous: 'Previous match', next: 'Next match', close: 'Close search',
    exact: 'Match case', expand: 'Expand all processes', collapse: 'Collapse all processes',
    none: 'No matches', hint: 'Thinking and tool details expand temporarily during search',
  },
};
const LIMIT = 1000;
const noHits: Range[] = [];
const source = '.chat-plain, .chat-markdown, .chat-code > pre, .chat-tool strong, ' +
  '.chat-question-receipt dt, .chat-question-receipt dd, .chat-tool pre, .process-tool-preview pre, .edit-diff .file-line code';
const readerChrome = '.markdown-reader-dialog, .markdown-reader-header, .markdown-json-tree';

// Search rendered text across inline emphasis and syntax highlighting. Ranges
// keep React's tree, the Markdown sanitizer and all clipboard sources intact.
function matches(root: HTMLElement, term: string, exact: boolean) {
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), exact ? 'gu' : 'giu');
  const found: Range[] = [];
  for (const body of root.querySelectorAll(source)) {
    if (body.closest('[hidden], ' + readerChrome + ', .edit-diff[data-mode=split] .file-pair > :nth-child(2)[data-sign=" "]')) continue;
    const tool = body.closest('.chat-tool');
    if (tool && body.matches('pre')) {
      const mirror = tool.parentElement?.querySelectorAll('.chat-question-receipt :is(dt,dd), .process-tool-preview pre, .edit-diff .file-line code');
      if (mirror && [...mirror].some(node => {
        const text = node.textContent ?? '';
        return exact ? text.includes(term) : text.toLowerCase().includes(term.toLowerCase());
      })) continue;
    }
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const element = node.parentElement;
      if (node.length && element?.closest(source) === body &&
          !element.closest('[hidden], .katex-mathml, ' + readerChrome)) nodes.push(node);
    }
    let index = 0;
    let offset = 0;
    const seek = (position: number) => {
      while (position >= offset + nodes[index].length) offset += nodes[index++].length;
    };
    for (const match of nodes.map(node => node.data).join('').matchAll(pattern)) {
      if (found.length > LIMIT) return found;
      const range = new Range();
      seek(match.index);
      range.setStart(nodes[index], match.index - offset);
      const end = match.index + match[0].length;
      seek(end - 1);
      range.setEnd(nodes[index], end - offset);
      found.push(range);
    }
  }
  return found;
}

function reveal(root: HTMLElement, hit: Range, opened: Set<HTMLDetailsElement>) {
  const parent = hit.startContainer.parentElement;
  for (let detail = parent?.closest<HTMLDetailsElement>('details[data-markdown-detail]');
    detail; detail = detail.parentElement?.closest<HTMLDetailsElement>('details[data-markdown-detail]')) {
    if (detail.open) continue;
    opened.add(detail);
    detail.dataset.markdownFindOpen = '';
    detail.open = true;
  }
  const native = revealMonacoDiff(hit);
  const scrollTarget = native?.selected ? native.host : undefined;
  const inner = scrollTarget ? undefined : parent?.closest('pre, .edit-diff__fallback');
  const diffCode = scrollTarget ? undefined : parent?.closest('.edit-diff .file-code');
  for (const el of [inner, diffCode, parent?.closest('.markdown-table-scroll'), root]) {
    const rect = scrollTarget?.getBoundingClientRect() ?? hit.getClientRects()[0];
    if (!el || !rect) continue;
    const bounds = el.getBoundingClientRect();
    el.scrollTop += rect.y - bounds.y - el.clientHeight / 2;
    if (!scrollTarget && (rect.left < bounds.left || rect.right > bounds.right)) el.scrollLeft += rect.x - bounds.x - 12;
  }
  return native?.host;
}

type Props = {
  jump?: { messageId: string; query: string };
  view: RefObject<HTMLDivElement>;
  expanded: boolean;
  toggle(): void;
  query: string;
  change(text: string): void;
  hasProcess: boolean;
};

export function ChatActions({ view, jump, expanded, toggle, query, change, hasProcess }: Props) {
  const t = labels[useLanguage()];
  const { shortcuts } = usePreferences();
  const [visible, show] = useState(false);
  const [target, mount] = useState<Element | null>(null);
  const [exact, setExact] = useState(false);
  const [result, update] = useState<{ query: string; exact: boolean; hits: Range[] }>();
  const hits = result?.query === query && result.exact === exact ? result.hits : noHits;
  const [position, move] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const lastHit = useRef<{ position: number; message?: string; range: Range }>();
  const nativeHit = useRef<HTMLElement>();
  const opened = useRef(new Set<HTMLDetailsElement>());
  const destination = useRef<Props['jump']>();
  const visited = useRef<Props['jump']>();
  const count = Math.min(hits.length, LIMIT);
  const active = Math.max(0, Math.min(position, count - 1));
  const search = (value: string) => { change(value); move(0); };
  const close = () => {
    show(false);
    search('');
    document.getElementById('prompt')?.focus({ preventScroll: true });
  };
  const open = () => {
    show(true);
    input.current?.select();
  };
  useLayoutEffect(() => { mount(document.getElementById('chat-actions')); }, []);
  useLayoutEffect(() => {
    if (!jump || visited.current === jump) return;
    visited.current = jump;
    destination.current = jump;
    show(true);
    setExact(false);
    change(jump.query);
    move(0);
  }, [jump, change]);
  const available = !Object.values(shortcuts).includes('Ctrl+F');
  useEffect(() => {
    if (!available) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || keyBinding(event) !== 'Ctrl+F' ||
          document.querySelector('dialog[open]') || !view.current?.checkVisibility() ||
          (event.target instanceof Element && event.target.closest('.workspace'))) return;
      event.preventDefault();
      if (event.target instanceof Element && event.target.closest('.edit-diff__monaco')) event.stopPropagation();
      open();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [available, view]);

  useLayoutEffect(() => {
    const root = view.current;
    lastHit.current = undefined;
    if (!root || !query) { update(undefined); return; }
    const collect = () => {
      const rows = matches(root, query, exact);
      const target = destination.current;
      if (target && target.query === query) {
        destination.current = undefined;
        const index = rows.findIndex(row => row.startContainer.parentElement?.closest<HTMLElement>('[data-message-id]')
          ?.dataset.messageId === target.messageId);
        if (index >= 0 && index < LIMIT) move(index);
        else {
          // A raw tool name or Markdown syntax may have no literal rendered match.
          const message = root.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(target.messageId) + '"]');
          if (message) {
            message.scrollIntoView({ block: 'center' });
            message.animate([{ background: 'var(--primary-muted)' }, { background: 'transparent' }], 1800);
          }
        }
      }
      update({ query, exact, hits: rows });
    };
    collect();
    const observer = new MutationObserver(changes => {
      if (changes.some(({ target, addedNodes, removedNodes }) => {
        const element = target instanceof Element ? target : target.parentElement;
        if (element?.closest(readerChrome)) return false;
        if (element?.closest(source)) return true;
        return [...addedNodes, ...removedNodes].some(node =>
          node instanceof Element && (node.matches(source) || node.querySelector(source)));
      })) collect();
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributeFilter: ['hidden'] });
    return () => observer.disconnect();
  }, [query, exact, view, jump]);
  useLayoutEffect(() => {
    const details = opened.current;
    return () => {
      clearMonacoDiffSearch(nativeHit.current);
      nativeHit.current = undefined;
      for (const detail of details) {
        if (!detail.isConnected || detail.dataset.markdownFindOpen === undefined) continue;
        delete detail.dataset.markdownFindOpen;
        detail.open = false;
      }
      details.clear();
    };
  }, [query]);
  useLayoutEffect(() => {
    const hit = query ? hits[active] : undefined;
    if (!hit || !view.current) {
      lastHit.current = undefined;
      clearMonacoDiffSearch(nativeHit.current);
      nativeHit.current = undefined;
      return;
    }
    CSS.highlights.set('chat-matches', new Highlight(...hits.slice(0, LIMIT)));
    const selected = new Highlight(hit);
    selected.priority = 1;
    CSS.highlights.set('chat-current', selected);
    // A new stream token elsewhere should not drag the viewport back here.
    const message = hit.startContainer.parentElement?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId;
    const previous = lastHit.current;
    const changedNativeRange = nativeHit.current && previous &&
      (previous.range.startContainer !== hit.startContainer || previous.range.startOffset !== hit.startOffset ||
        previous.range.endContainer !== hit.endContainer || previous.range.endOffset !== hit.endOffset);
    if (previous?.position !== active || previous.message !== message || changedNativeRange ||
        hit.startContainer.parentElement?.closest('details[data-markdown-detail]:not([open])')) {
      const host = hit.startContainer.parentElement?.closest<HTMLElement>('.edit-diff__hunk');
      if (nativeHit.current !== host) clearMonacoDiffSearch(nativeHit.current);
      nativeHit.current = reveal(view.current, hit, opened.current);
    }
    lastHit.current = { position: active, message, range: hit };
    return () => {
      CSS.highlights.delete('chat-matches');
      CSS.highlights.delete('chat-current');
    };
  }, [hits, active, query, view]);

  const next = (direction: number) => { if (count) move((active + direction + count) % count); };
  const expandLabel = expanded ? t.collapse : t.expand;
  return <>
    {target && createPortal(<>
      {hasProcess && <button type="button" id="chat-expand" title={query ? t.hint : expandLabel}
        aria-label={expandLabel} aria-pressed={expanded} disabled={!!query} onClick={toggle}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.5 4.5A2.5 2.5 0 0 0 5 6a3 3 0 0 0-1.25 5.55A3.5 3.5 0 0 0 6 17.5a3 3 0 0 0 5 1.8V6.5a2 2 0 0 0-1.5-2Z" />
          <path d="M14.5 4.5A2.5 2.5 0 0 1 19 6a3 3 0 0 1 1.25 5.55A3.5 3.5 0 0 1 18 17.5a3 3 0 0 1-5 1.8V6.5a2 2 0 0 1 1.5-2Z" />
          <path d="M7 8.5c1.1 0 2 .9 2 2M17 8.5c-1.1 0-2 .9-2 2M7 15c1.1 0 2-.9 2-2M17 15c-1.1 0-2-.9-2-2" />
        </svg>
      </button>}
      <button type="button" id="chat-find" title={t.find + (available ? ' (Ctrl+F)' : '')}
        aria-label={t.find} aria-expanded={visible} onClick={visible ? close : open}><MagnifyingGlassIcon /></button>
    </>, target)}
    {visible && <div role="search" className="chat-find-bar" aria-label={t.find}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); close(); }
        if (event.key === 'Enter' && event.target === input.current) {
          event.preventDefault();
          next(event.shiftKey ? -1 : 1);
        }
      }}>
      <input autoFocus aria-label={t.find} placeholder={t.find} title={t.hint} ref={input}
        maxLength={400} value={query} onChange={e => search(e.currentTarget.value)} />
      <output aria-live="polite">{query && (count ? (active + 1) + ' / ' + count + (hits.length > LIMIT ? '+' : '') : t.none)}</output>
      <button type="button" title={t.exact} aria-label={t.exact} aria-pressed={exact}
        onClick={() => { setExact(!exact); move(0); input.current?.focus(); }}>Aa</button>
      <button type="button" title={t.previous} aria-label={t.previous} disabled={!count} onClick={() => next(-1)}><ChevronUpIcon /></button>
      <button type="button" title={t.next} aria-label={t.next} disabled={!count} onClick={() => next(1)}><ChevronDownIcon /></button>
      <button type="button" title={t.close} aria-label={t.close} onClick={close}><XMarkIcon /></button>
    </div>}
  </>;
}
