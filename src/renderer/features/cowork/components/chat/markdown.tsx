import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, ClipboardIcon, ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import 'katex/dist/katex.min.css';

import { highlightCode } from '@shared/markdown/codeHighlighting.js';
import { markdownParseLimit, streamingMarkdownParts } from '@shared/markdown/streaming.js';
import { useLanguage } from '@/services/i18n';
import type { Reference } from '../composer/references';
import { FileScope } from './file-links';
import { chatMarkdown, renderChatMarkdown } from './markdown-render';
import { MarkdownCodeReader, MarkdownTableReader, type MarkdownReaderPreferences } from './markdown-readers';

export const WebLinkScope = createContext(false);

const labels = {
  zh: { copy: '复制', copied: '已复制', failed: '复制失败' },
  en: { copy: 'Copy', copied: 'Copied', failed: 'Copy failed' },
};

export function CopyButton({ text, floating = false }: { text: string; floating?: boolean }) {
  const [status, setStatus] = useState<keyof typeof labels.zh>('copy');
  const label = labels[useLanguage()][status];
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const Icon = status === 'copy' ? ClipboardIcon : status === 'copied' ? CheckIcon : ExclamationTriangleIcon;
  return (
    <button type="button" title={label} aria-label={label} data-copy-state={status}
      className={floating ? 'chat-copy chat-message-copy' : 'chat-copy'} onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setStatus('copied');
      } catch {
        setStatus('failed');
      }
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setStatus('copy'), 1800);
    }}>
      {floating && status === 'copy' ? <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect width="14" height="14" x="8" y="8" rx="2" />
        <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
      </svg> : <Icon width={15} height={15} />}
    </button>
  );
}

export function CodeText({ text, language }: { text: string; language: string }) {
  return <code className="hljs" dangerouslySetInnerHTML={{ __html: highlightCode(text, language) }} />;
}

type DisclosureChoices = Map<string, boolean>;
type ReaderChoices = Map<string, MarkdownReaderPreferences>;
type InlineImage = { src: string; alt: string };
type SectionOptions = Parameters<typeof renderChatMarkdown>[1];
const noTargets: HTMLElement[] = [];

const markdownLabels = {
  zh: { details: '查看详情', image: '预览图片', close: '关闭预览' },
  en: { details: 'View details', image: 'Preview image', close: 'Close preview' },
};

function ImagePreview({ image, onClose }: { image: InlineImage; onClose(): void }) {
  const t = markdownLabels[useLanguage()];
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog className="attachment-preview" ref={modal} aria-label={t.image}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><strong>{image.alt}</strong><button type="button" aria-label={t.close}
      title={t.close} onClick={onClose}><XMarkIcon /></button></header>
    <img src={image.src} alt={image.alt} />
  </dialog>, document.body);
}

const MarkdownSection = memo(function MarkdownSection({
  text, className, options, disclosures, readerChoices, onReference,
}: {
  text: string;
  className?: string;
  options: SectionOptions;
  disclosures?: DisclosureChoices;
  readerChoices?: ReaderChoices;
  onReference?(reference: Reference): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const userToggles = useRef(new WeakSet<HTMLDetailsElement>());
  const [targets, setTargets] = useState<HTMLElement[]>([]);
  const [image, setImage] = useState<InlineImage>();
  const rendered = useMemo(() => renderChatMarkdown(text, options), [text, options]);

  useLayoutEffect(() => {
    const host = root.current!;
    setTargets(rendered.readers.length ? Array.from(host.querySelectorAll<HTMLElement>('[data-markdown-reader]')) : noTargets);
    if (!disclosures?.size) return;
    for (const detail of host.querySelectorAll<HTMLDetailsElement>('details[data-markdown-detail]')) {
      const open = disclosures.get(detail.dataset.markdownDetail!);
      if (open !== undefined) detail.open = open;
    }
  }, [rendered, disclosures]);

  useLayoutEffect(() => {
    const host = root.current;
    if (!host || !disclosures) return;
    const remember = (event: Event) => {
      const detail = event.target;
      if (detail instanceof HTMLDetailsElement && detail.dataset.markdownDetail && userToggles.current.delete(detail)) {
        disclosures.set(detail.dataset.markdownDetail, detail.open);
      }
    };
    host.addEventListener('toggle', remember, true);
    return () => host.removeEventListener('toggle', remember, true);
  }, [disclosures]);

  function click(event: MouseEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const reference = target.closest<HTMLElement>('button[data-chat-reference]');
    const value = reference && rendered.references?.[Number(reference.dataset.chatReference)];
    if (value) onReference?.(value);
    const preview = target.closest('button[data-markdown-image]')?.querySelector('img');
    if (preview) setImage({ src: preview.src, alt: preview.alt });
    const disclosure = target.closest('summary')?.parentElement;
    if (disclosure instanceof HTMLDetailsElement && !target.closest('button, a, input') && !event.defaultPrevented) {
      delete disclosure.dataset.markdownFindOpen;
      userToggles.current.add(disclosure);
    }
  }

  return <>
    <div ref={root} className={className ?? 'chat-markdown'} onClick={click}
      dangerouslySetInnerHTML={{ __html: rendered.html }} />
    {targets.map(node => {
      if (!root.current?.contains(node)) return null;
      const id = Number(node.dataset.markdownReader);
      const reader = rendered.readers[id];
      if (!reader) return null;
      if (reader.kind === 'table') return createPortal(<MarkdownTableReader html={reader.html} onContentClick={click} />, node, id);
      let preferences = readerChoices?.get(reader.identity);
      if (!preferences && readerChoices) {
        preferences = {};
        readerChoices.set(reader.identity, preferences);
      }
      return createPortal(<MarkdownCodeReader source={reader.source} language={reader.language}
        complete={reader.complete} preferences={preferences} />, node, id);
    })}
    {image && <ImagePreview image={image} onClose={() => setImage(undefined)} />}
  </>;
});

const MarkdownContent = memo(function MarkdownContent({
  text, streaming = false, userMessage = false, rich = false, allowDetails = false,
  className, workspace, webLinks, onReference,
}: {
  text: string;
  streaming?: boolean;
  userMessage?: boolean;
  rich?: boolean;
  allowDetails?: boolean;
  className?: string;
  workspace?: string;
  webLinks?: boolean;
  onReference?(reference: Reference): void;
}) {
  const labels = markdownLabels[useLanguage()];
  const disclosures = useRef<DisclosureChoices>(new Map());
  const readerChoices = useRef<ReaderChoices>(new Map());
  const openReferences = Boolean(onReference);
  const options = useMemo<SectionOptions>(() => ({
    workspace, webLinks, userMessage, rich, allowDetails, openReferences,
    detailsLabel: labels.details, imageLabel: labels.image,
  }), [workspace, webLinks, userMessage, rich, allowDetails, openReferences, labels]);
  const parts = useMemo(() => streaming && text.length <= markdownParseLimit
    ? streamingMarkdownParts(text, chatMarkdown, allowDetails) : undefined, [text, streaming, allowDetails]);
  const stable = parts?.stable ?? text;
  const offset = useMemo(() => stable.split('\n').length - 1, [stable]);
  const tailOptions = useMemo<SectionOptions>(() => ({
    ...options, streaming: true, streamingDetails: parts?.streamingDetails, lineOffset: offset,
  }), [options, parts?.streamingDetails, offset]);

  if (text.length > markdownParseLimit) return <div dir="auto" className={className ?? 'chat-plain'}>{text}</div>;
  return <div dir="auto" className={className}>
    {stable && <MarkdownSection text={stable} options={options} disclosures={disclosures.current}
      readerChoices={readerChoices.current} onReference={onReference} />}
    {parts?.tail && (parts.tailMode === 'plain'
      ? <div className="chat-plain markdown-streaming-tail">{parts.tail}</div>
      : <MarkdownSection text={parts.tail} options={tailOptions} disclosures={disclosures.current}
        readerChoices={readerChoices.current} onReference={onReference} />)}
  </div>;
});

export const Markdown = memo(function Markdown({ text, streaming, userMessage, className, onReference }: {
  text: string;
  streaming?: boolean;
  userMessage?: boolean;
  className?: string;
  onReference?(reference: Reference): void;
}) {
  const workspace = useContext(FileScope);
  const webLinks = useContext(WebLinkScope);
  return <MarkdownContent text={text} streaming={streaming} userMessage={userMessage} rich allowDetails
    className={className} workspace={workspace} webLinks={webLinks} onReference={onReference} />;
});

export const ThinkingMarkdown = memo(function ThinkingMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return <MarkdownContent text={text} streaming={streaming} />;
});

export const StaticMarkdown = memo(function StaticMarkdown({ text, className }: { text: string; className?: string }) {
  return <MarkdownContent text={text} className={className} />;
});
