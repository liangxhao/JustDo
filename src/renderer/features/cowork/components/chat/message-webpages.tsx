import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowTopRightOnSquareIcon, GlobeAltIcon } from '@heroicons/react/24/outline';

import { externalWebpage, scanEmbedShortcodes } from '@shared/browser/embed-shortcodes';
import { WebpageAdmission, type WebpageBounds } from '@shared/browser/message-webpages';
import { useLanguage } from '@/services/i18n';
import { usePreferences } from '@/services/rendererPreferences';
import { Markdown } from './markdown';

import './message-webpages.css';

export const MessageWebpageScope = createContext<{ sessionId: string; visible: boolean; open(url: string): void } | null>(null);
const overlays = 'dialog[open], [role="dialog"], [role="menu"], [role="listbox"]';

function visibleBounds(body: HTMLElement, scroll: HTMLElement): WebpageBounds | null {
  if (document.visibilityState === 'hidden' || document.querySelector('dialog[open]') || !body.checkVisibility()) return null;
  const anchor = body.getBoundingClientRect();
  const viewport = scroll.getBoundingClientRect();
  const x = Math.ceil(Math.max(anchor.left, viewport.left, 0));
  const y = Math.ceil(Math.max(anchor.top, viewport.top, 0));
  const width = Math.floor(Math.min(anchor.right, viewport.right, window.innerWidth) - x);
  const height = Math.floor(Math.min(anchor.bottom, viewport.bottom, window.innerHeight) - y);
  if (width < 1 || height < 1) return null;
  for (const overlay of document.querySelectorAll<HTMLElement>(overlays)) {
    if (!overlay.checkVisibility()) continue;
    const box = overlay.getBoundingClientRect();
    if (box.left < x + width && box.right > x && box.top < y + height && box.bottom > y) return null;
  }
  const top = document.elementFromPoint(x + width / 2, y + height / 2);
  return top && body.contains(top) ? { x, y, width, height } : null;
}

function Webpage({ messageId, offset, page, fallback }: {
  messageId: string; offset: number; page: NonNullable<ReturnType<typeof externalWebpage>>; fallback?: string;
}) {
  const scope = useContext(MessageWebpageScope)!;
  const zh = useLanguage() === 'zh';
  const { allowExternalEmbedUrls } = usePreferences();
  const host = window.harness.messageWebpages;
  const card = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const volatile = useRef<{ id?: string; requesting?: boolean }>({});
  const [wanted, want] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof host.open>>>();
  const unavailable = result === WebpageAdmission.Unavailable;
  const disabled = !(result && typeof result === 'object') && !allowExternalEmbedUrls;
  const ready = result && typeof result === 'object' ? result.id : undefined;

  useEffect(() => {
    const lease: typeof volatile.current = {};
    volatile.current = lease;
    return () => {
      if (volatile.current === lease) volatile.current = {};
      if (lease.id) void host.close(lease.id).catch(() => {});
    };
  }, [host]);

  useEffect(() => {
    const element = card.current;
    if (wanted || !element || !scope.visible) return;
    const scroll = element.closest<HTMLElement>('.chat-scroll');
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) want(true);
    }, { root: scroll });
    observer.observe(element);
    return () => observer.disconnect();
  }, [wanted, scope.visible]);

  useEffect(() => {
    const lease = volatile.current;
    if (!wanted || !scope.visible || !allowExternalEmbedUrls || lease.requesting ||
        (result && result !== WebpageAdmission.Disabled)) return;
    lease.requesting = true;
    void host.open({ sessionId: scope.sessionId, messageId, offset, url: page.url })
      .catch(() => WebpageAdmission.Unavailable)
      .then(next => {
        lease.requesting = false;
        if (typeof next === 'object') lease.id = next.id;
        if (volatile.current === lease) setResult(next);
        else if (lease.id) void host.close(lease.id).catch(() => {});
      });
  }, [host, wanted, scope.visible, scope.sessionId, allowExternalEmbedUrls, messageId, offset, page.url, result]);

  useLayoutEffect(() => {
    const anchor = body.current;
    const scroll = anchor?.closest<HTMLElement>('.chat-scroll');
    if (!ready || !anchor || !scroll || !scope.visible) return;
    let frame = 0;
    let previous: WebpageBounds | null | undefined;
    const viewId = ready;
    const place = () => {
      frame = 0;
      const next = visibleBounds(anchor, scroll);
      if (next === previous || (next && previous && next.x === previous.x && next.y === previous.y &&
          next.width === previous.width && next.height === previous.height)) return;
      previous = next;
      void host.layout(viewId, next).catch(() => {});
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(place); };
    const resume = () => { previous = undefined; queue(); };
    const resize = new ResizeObserver(queue);
    resize.observe(anchor);
    resize.observe(scroll);
    const content = anchor.closest('.chat-list');
    if (content) resize.observe(content);
    const dialogs = new MutationObserver(changes => {
      const isOverlay = (node: Node) => node instanceof HTMLElement &&
        (node instanceof HTMLDialogElement || node.matches(overlays));
      const containsOverlay = (node: Node) => isOverlay(node) ||
        (node instanceof HTMLElement && !!node.querySelector(overlays));
      if (changes.some(change => change.type === 'attributes' ? isOverlay(change.target) :
          [...change.addedNodes, ...change.removedNodes].some(containsOverlay))) queue();
    });
    dialogs.observe(document.body, { attributes: true, attributeFilter: ['open', 'hidden'], childList: true, subtree: true });
    scroll.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    place();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      dialogs.disconnect();
      scroll.removeEventListener('scroll', queue);
      window.removeEventListener('resize', queue);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      void host.layout(ready, null).catch(() => {});
    };
  }, [host, ready, scope.visible]);

  const openLabel = zh ? '在浏览器中打开' : 'Open in browser';
  return <section ref={card} className="message-webpage" data-webpage-state={ready ? 'ready' : disabled ? 'disabled' : unavailable ? 'unavailable' : 'pending'}>
    <header>
      <GlobeAltIcon aria-hidden="true" />
      <strong title={page.url}>{page.title}</strong>
      <button type="button" title={openLabel} onClick={() => scope.open(page.url)}>
        <ArrowTopRightOnSquareIcon aria-hidden="true" />{openLabel}
      </button>
    </header>
    {disabled || unavailable ? <div role="status" className="message-webpage-fallback">
      {disabled ? (zh ? '已关闭外部网页内嵌。' : 'External webpage embeds are disabled.')
        : (zh ? '无法加载内嵌网页。' : 'The embedded webpage could not be loaded.')}
      {fallback && <Markdown text={fallback} />}
    </div> : <div ref={body} className="message-webpage-body" style={{ height: page.height }}
      aria-label={page.title}>
      {!ready && wanted && <span role="status">{zh ? '正在加载网页…' : 'Loading webpage…'}</span>}
    </div>}
  </section>;
}

export const AssistantMarkdown = memo(function AssistantMarkdown({ text, messageId, streaming }: {
  text: string; messageId: string; streaming: boolean;
}) {
  const scope = useContext(MessageWebpageScope);
  const embeds = !!scope && !streaming && /\[embed\s/i.test(text);
  const segments = useMemo(() => embeds ? scanEmbedShortcodes(text) : undefined, [embeds, text]);
  if (!segments?.some(segment => segment.type === 'embed')) return <Markdown text={text} streaming={streaming} />;
  return <>{segments.map(segment => {
    if (segment.type === 'text') return <Markdown key={segment.start} text={segment.text} />;
    const page = externalWebpage(segment.attributes);
    return page ? <Webpage key={JSON.stringify([segment.start, page.url])}
      messageId={messageId} offset={segment.start} page={page} fallback={segment.fallbackText} />
      : <Markdown key={segment.start} text={segment.rawText} />;
  })}</>;
});
