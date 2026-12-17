import { ArrowUpRightIcon, PhotoIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState, type CSSProperties, type DragEventHandler } from 'react';

import { useLanguage } from '@/services/i18n';
import type { MessageMediaKind } from '@shared/preview/files.js';
import { MessageFileCard } from '../shared/message-file-card';
import { MessageImagePreview } from '../shared/message-image-preview';
import './assistant-media.css';

export type AssistantMedia = { name: string; kind: MessageMediaKind } & (
  | { workspace: string; path: string; seq?: never }
  | { seq: number; workspace?: never; path?: never; kind: 'image' });

export type DragDelivery = (path: string) => Promise<boolean>;

const labels = {
  zh: { images: '交付图片', preview: '预览图片', open: '打开文件', retry: '重试预览',
    unavailable: '无法预览此文件。' },
  en: { images: 'Delivered images', preview: 'Preview image', open: 'Open file', retry: 'Retry preview',
    unavailable: 'Could not preview this file.' },
};

function useMediaSource(sessionId: string, { kind, workspace, path, seq }: AssistantMedia, retain: boolean) {
  const anchor = useRef<HTMLElement>(null);
  const [nearby, setNearby] = useState(false);
  const [source, setSource] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => setNearby(entries.at(-1)?.isIntersecting === true),
      { rootMargin: '200px 0px' });
    observer.observe(anchor.current!);
    return () => observer.disconnect();
  }, []);

  const active = nearby || retain;
  useEffect(() => {
    setSource(undefined);
    if (!active || failed) return;
    let current = true;
    let lease: string | undefined;
    const release = (url: string) => void window.harness.files.releaseMessageMedia(url).catch(() => {});
    async function load() {
      if (workspace && path) {
        const result = await window.harness.files.previewMessageMedia(sessionId, workspace, path);
        if (result && current) lease = result.url;
        else if (result) release(result.url);
        return result?.type === kind ? result.url : null;
      }
      if (seq === undefined) return null;
      const file = await window.harness.preview(sessionId, seq, 0);
      return 'data' in file && file.mediaType !== 'text/plain' ? `data:${file.mediaType};base64,${file.data}` : null;
    }
    void load().then(result => {
      if (!current) return;
      if (result) setSource(result);
      else setFailed(true);
    }, () => { if (current) setFailed(true); });
    return () => {
      current = false;
      if (lease) release(lease);
    };
  }, [active, sessionId, path, workspace, seq, kind, failed]);
  return { anchor, source: failed ? null : source, fail: () => setFailed(true), reload: () => setFailed(false) };
}

function Player({ kind, url, name, position, setPlaying, onError }: {
  kind: 'audio' | 'video'; url: string; name: string; position: { current: number };
  setPlaying(playing: boolean): void; onError(): void;
}) {
  const ref = useRef<HTMLMediaElement | null>(null);
  useEffect(() => {
    const media = ref.current!;
    return () => {
      media.pause();
      media.removeAttribute('src');
      media.load();
    };
  }, [url]);
  const common = {
    src: url, 'aria-label': name, controls: true, preload: 'metadata',
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => { position.current = 0; setPlaying(false); },
    onTimeUpdate: () => { if (ref.current && !ref.current.ended) position.current = ref.current.currentTime; },
    onLoadedMetadata: () => {
      const media = ref.current;
      if (media && position.current > 0 && position.current < media.duration) media.currentTime = position.current;
    },
    onError,
  };
  return kind === 'audio' ? <audio {...common} ref={node => { ref.current = node; }} />
    : <video {...common} playsInline ref={node => { ref.current = node; }} />;
}

type MediaActions = { onOpen?(path: string): void; onDragStart?(path: string): DragEventHandler<HTMLButtonElement> | undefined };

export function AssistantMediaItem({ item, sessionId, onOpen, onDragStart }: MediaActions & {
  item: AssistantMedia; sessionId: string;
}) {
  const { kind, name, path, seq } = item;
  const t = labels[useLanguage()];
  const [playing, setPlaying] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const [imageSize, setImageSize] = useState<{ width: number; ratio: number }>();
  const position = useRef(0);
  const { anchor, source, fail, reload } = useMediaSource(sessionId, item, playing || enlarged);
  const open = path !== undefined && onOpen ? () => onOpen(path) : undefined;
  const label = t.open + ' · ' + name;
  const drag = path !== undefined ? onDragStart?.(path) : undefined;
  const imageStyle = imageSize && source !== null ? {
    '--chat-media-image-width': `min(${imageSize.width}px, var(--chat-media-image-edge), calc(var(--chat-media-image-edge) * ${imageSize.ratio}))`,
  } as CSSProperties : undefined;
  const file = open && <MessageFileCard name={name} className="chat-delivery-file" aria-label={label} title={path}
    data-delivery-path={path} onClick={open} draggable={!!drag} onDragStart={drag} />;

  return <figure ref={anchor} className="chat-assistant-media" data-media-kind={kind} data-media-path={path}
    style={imageStyle} data-browser-screenshot={seq !== undefined ? '' : undefined}>
    {kind === 'image' && source !== null ? <>
      <button type="button" className="chat-media-image" aria-label={t.preview + ' · ' + name} title={name}
        data-preview={seq !== undefined ? 0 : undefined} disabled={!source} draggable={!!drag} onDragStart={drag}
        onClick={() => setEnlarged(true)}>
        {source ? <img src={source} alt={name} draggable={false} decoding="async" onError={fail}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
            if (naturalWidth && naturalHeight) setImageSize({ width: naturalWidth, ratio: naturalWidth / naturalHeight });
          }} /> : <span className="chat-media-image-placeholder" aria-hidden="true" style={{ aspectRatio: imageSize?.ratio }}>
          <PhotoIcon />
        </span>}
      </button>
      {open && <button type="button" className="chat-media-open" aria-label={label} title={label}
        data-delivery-path={path} onClick={open}><ArrowUpRightIcon aria-hidden="true" /></button>}
      {enlarged && source && <MessageImagePreview image={{ src: source, alt: name }} onClose={() => setEnlarged(false)} />}
    </> : <>
      {file || <MessageFileCard name={name} title={t.retry} aria-label={t.retry + ' · ' + name} onClick={reload} />}
      {kind !== 'image' && source !== null && <div className="chat-media-player">
        {source && <Player key={source} kind={kind} url={source} name={name} position={position} setPlaying={setPlaying}
          onError={() => { setPlaying(false); fail(); }} />}
      </div>}
      {source === null && <small role="status">{t.unavailable}</small>}
    </>}
  </figure>;
}

const imagesPerRow = 3;

export function AssistantImageGallery({ images, sessionId, onOpen, onDragStart }: MediaActions & {
  images: readonly AssistantMedia[]; sessionId: string;
}) {
  const t = labels[useLanguage()];
  if (!images.length) return null;
  const rows: AssistantMedia[][] = [];
  for (let index = 0; index < images.length; index += imagesPerRow) rows.push(images.slice(index, index + imagesPerRow));
  return <section className="chat-media-gallery" aria-label={t.images}>
    {rows.map(row => <div className="chat-media-image-row" key={row[0].path ?? row[0].seq}
      style={{ '--chat-media-image-columns': row.length } as CSSProperties}>
      {row.map(item => <AssistantMediaItem key={item.path ?? item.seq} sessionId={sessionId} item={item}
        onOpen={onOpen} onDragStart={onDragStart} />)}
    </div>)}
  </section>;
}
