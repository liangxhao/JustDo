import { type FocusEvent, type MouseEvent, type RefObject, type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useLanguage } from '@/services/i18n';
import './minimap.css';

type Row = Snapshot['messages'][number];
type MinimapTurn = { user?: Row; rows: readonly Row[] };
type Entry = { id: string; user: string; replies: string[] };
type Preview = { id: string; top: number };
const limit = 250;

function previewText(value: string, length: number) {
  return value.slice(0, 4096)
    .replace(/^MEDIA\s*:[^\n]+$/gim, ' ')
    .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, length);
}

function entriesOf(turns: readonly MinimapTurn[]): Entry[] {
  const entries: Entry[] = [];
  for (const { user, rows } of turns) {
    if (user && !user.steering) {
      entries.push({ id: user.id, user: user.text, replies: [] });
    }
    const entry = entries.at(-1);
    if (!entry) continue;
    for (const row of rows) {
      if (row.role === 'assistant' && row.text) entry.replies.push(row.text);
    }
  }
  return entries;
}

export function ChatMinimap({ turns, scrollRef, onNavigate }: {
  turns: readonly MinimapTurn[];
  scrollRef: RefObject<HTMLDivElement>;
  onNavigate(): void;
}) {
  const zh = useLanguage() === 'zh';
  const entries = useMemo(() => entriesOf(turns), [turns]);
  const anchorKey = JSON.stringify(entries.map(entry => entry.id));
  const anchors = useRef<Map<string, HTMLElement>>(new Map());
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string>();
  const [preview, setPreview] = useState<Preview>();
  const center = entries.findIndex(entry => entry.id === active);
  const start = Math.max(0, Math.min(entries.length - limit, (center < 0 ? entries.length - 1 : center) - (limit >> 1)));
  const visible = useMemo(() => entries.slice(start, start + limit).map(entry => ({
    ...entry, userText: previewText(entry.user, 180),
  })), [entries, start]);
  const hovered = preview && visible.find(entry => entry.id === preview.id);
  const assistant = useMemo(() => {
    if (!hovered) return '';
    let text = '';
    for (const reply of hovered.replies) {
      text = (text + ' ' + previewText(reply, 320)).trim().slice(0, 320);
      if (text.length >= 320) break;
    }
    return text;
  }, [hovered]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const ids: string[] = JSON.parse(anchorKey);
    if (!scroller || ids.length < 2) return;
    const rows = new Map<string, HTMLElement>();
    for (const section of scroller.querySelectorAll<HTMLElement>('.chat-group--user[data-message-id]')) {
      if (section.dataset.messageId) rows.set(section.dataset.messageId, section);
    }
    const ordered = ids.flatMap(id => {
      const row = rows.get(id);
      return row ? [{ id, row }] : [];
    });
    anchors.current = new Map(ordered.map(({ id, row }) => [id, row]));
    let frame: number | undefined;
    const readPosition = () => {
      frame = undefined;
      if (!ordered.length || !scroller.clientHeight) return;
      const height = scroller.clientHeight;
      const atBottom = scroller.scrollHeight - height - scroller.scrollTop <= 1;
      const activation = scroller.getBoundingClientRect().top + Math.min(120, Math.max(48, height * .18));
      let first = 0;
      let past = ordered.length;
      while (first < past) {
        const middle = (first + past) >> 1;
        if (ordered[middle].row.getBoundingClientRect().top <= activation) first = middle + 1;
        else past = middle;
      }
      setActive(ordered[atBottom ? ordered.length - 1 : Math.max(0, first - 1)].id);
    };
    const schedule = () => { frame ??= requestAnimationFrame(readPosition); };
    const resize = new ResizeObserver(schedule);
    resize.observe(scroller);
    if (scroller.firstElementChild) resize.observe(scroller.firstElementChild);
    scroller.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      resize.disconnect();
      scroller.removeEventListener('scroll', schedule);
      anchors.current.clear();
    };
  }, [anchorKey, scrollRef]);

  useLayoutEffect(() => {
    const current = track.current;
    const marker = current?.querySelector('[aria-current=true]');
    if (!current || !marker) return;
    const outer = current.getBoundingClientRect();
    const inner = marker.getBoundingClientRect();
    if (inner.top < outer.top) current.scrollTop += inner.top - outer.top;
    else if (inner.bottom > outer.bottom) current.scrollTop += inner.bottom - outer.bottom;
  }, [active, start]);

  useLayoutEffect(() => {
    if (preview && !hovered) setPreview(undefined);
  }, [preview, hovered]);

  function jump(id: string) {
    const scroller = scrollRef.current;
    const anchor = anchors.current.get(id);
    if (!scroller || !anchor || !scroller.contains(anchor)) return;
    setActive(id);
    const target = scroller.scrollTop + anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
    const top = Math.min(scroller.scrollHeight - scroller.clientHeight, Math.max(0, target));
    if (Math.abs(top - scroller.scrollTop) < 1) return;
    onNavigate();
    scroller.scrollTo({ top, behavior: 'smooth' });
  }

  function show(id: string, event: MouseEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>) {
    const button = event.currentTarget.getBoundingClientRect();
    const nav = event.currentTarget.closest('.chat-minimap')?.getBoundingClientRect();
    if (!nav) return;
    setPreview({ id, top: Math.min(Math.max(28, nav.height - 28), Math.max(28, button.top - nav.top + button.height / 2)) });
  }

  if (entries.length < 2) return null;
  const userLabel = zh ? '用户消息' : 'User message';
  return <div className="chat-minimap-overlay">
    <nav className="chat-minimap" aria-label={zh ? '对话导航' : 'Conversation navigation'} onMouseLeave={() => setPreview(undefined)}>
      <div ref={track} className="chat-minimap__track">
        {visible.map(entry => <button key={entry.id} type="button" className="chat-minimap__item"
          aria-current={entry.id === active ? 'true' : undefined} aria-label={entry.userText || userLabel}
          data-minimap-target={entry.id} onClick={() => jump(entry.id)}
          onMouseEnter={event => show(entry.id, event)} onFocus={event => show(entry.id, event)}
          onBlur={() => setPreview(undefined)}>
          <span aria-hidden="true" className="chat-minimap__line" style={{
            '--minimap-line-width': Math.min(8, 3 + Math.ceil((entry.userText.length +
              entry.replies.reduce((sum, reply) => sum + reply.length, 0)) / 96)) + 'px',
          } as CSSProperties} />
        </button>)}
      </div>
      {hovered && preview && <div className="chat-minimap__preview" style={{ top: preview.top }} aria-hidden="true">
        <div className="chat-minimap__preview-user">{hovered.userText || userLabel}</div>
        {assistant && <div className="chat-minimap__preview-assistant">{assistant}</div>}
      </div>}
    </nav>
  </div>;
}
