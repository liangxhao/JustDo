import { ArrowPathIcon, ArrowTopRightOnSquareIcon, MinusIcon, PlusIcon } from '@heroicons/react/24/outline';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { FilePreview } from '../files.js';
import { FileMarkdown } from './file-preview-markdown';
import { WorkspaceFileIcon } from './file-type-icon';
import { useLanguage } from './i18n';
import { covered } from './native-viewport';
import './file-preview.css';

const labels = {
  zh: {
    unsupported: '此文件不支持预览', binary: '此格式没有可用的侧栏预览。', large: '文件过大，无法预览。',
    invalidText: '文件不是有效的 UTF-8 文本。可以使用系统应用查看原始编码。',
    htmlEncoding: '文件编码不支持源码编辑。', htmlSize: '文件过大，无法编辑源码。',
    mediaFailed: '无法播放此文件。其编码可能不受支持。', nativeFailed: '无法打开文件预览。',
    failed: '无法显示此图片。', reload: '重新加载', open: '使用系统默认应用打开', openFailed: '无法打开文件。',
    zoomOut: '缩小', zoomIn: '放大', fit: '适合区域', actual: '实际大小',
  },
  en: {
    unsupported: 'File preview unavailable', binary: 'No sidebar preview is available for this format.', large: 'File is too large to preview.',
    invalidText: 'The file contains invalid UTF-8. Open it in your system app to view the original encoding.',
    htmlEncoding: 'Source editing is unavailable for this file encoding.', htmlSize: 'The file is too large for source editing.',
    mediaFailed: 'Could not play this file. Its codec may be unsupported.', nativeFailed: 'Could not open the file preview.',
    failed: 'Could not display this image.', reload: 'Reload', open: 'Open in the default app', openFailed: 'Could not open the file.',
    zoomOut: 'Zoom out', zoomIn: 'Zoom in', fit: 'Fit to view', actual: 'Actual size',
  },
};

interface PreviewProps {
  file: FilePreview;
  workspace: string;
  path: string;
  active: boolean;
  onOpenFile(path: string): void;
  onOpenUrl?(url: string): void;
  onReload(): void;
}

function SystemOpen({ workspace, path, id }: Pick<PreviewProps, 'workspace' | 'path'> & { id?: string }) {
  const t = labels[useLanguage()];
  const [failed, fail] = useState(false);
  const [busy, lock] = useState(false);
  async function open() {
    if (busy) return;
    lock(true);
    fail(!await window.harness.files.open(workspace, path, 'default').catch(() => false));
    lock(false);
  }
  return <>
    <button id={id} className="file-preview-system-open" type="button" disabled={busy} onClick={() => void open()}>
      <ArrowTopRightOnSquareIcon aria-hidden="true" /><span>{t.open}</span>
    </button>
    {failed && <p role="alert">{t.openFailed}</p>}
  </>;
}

function Reload({ onReload }: Pick<PreviewProps, 'onReload'>) {
  const text = labels[useLanguage()].reload;
  return <button type="button" aria-label={text} title={text} onClick={onReload}><ArrowPathIcon aria-hidden="true" /></button>;
}

function Media({ type, url, active, workspace, path, onReload }: Omit<PreviewProps, 'file' | 'onOpenFile' | 'onOpenUrl'> & {
  type: 'audio' | 'video'; url: string;
}) {
  const t = labels[useLanguage()];
  const ref = useRef<HTMLMediaElement>();
  const [failed, fail] = useState(false);
  useEffect(() => { if (!active) ref.current?.pause(); }, [active]);
  useEffect(() => {
    const media = ref.current;
    return () => {
      media?.pause();
      media?.removeAttribute('src');
      media?.load();
    };
  }, []);
  const setMedia = (media: HTMLMediaElement | null) => { ref.current = media ?? undefined; };
  return <section className="file-media-viewer">
    {failed ? <div className="file-preview-message">
      <p role="alert">{t.mediaFailed}</p>
      <div className="file-preview-tools"><Reload onReload={onReload} /><SystemOpen workspace={workspace} path={path} /></div>
    </div> : type === 'audio'
      ? <audio id="file-media" src={url} controls preload="metadata" ref={setMedia} aria-label={path} onError={() => fail(true)} />
      : <video id="file-media" src={url} controls playsInline preload="metadata" ref={setMedia} aria-label={path} onError={() => fail(true)} />}
  </section>;
}

interface Point { x: number; y: number }
interface Size { width: number; height: number }
const center = { x: 0, y: 0 };

function ImageViewer({ url, path, workspace }: Pick<PreviewProps, 'path' | 'workspace'> & { url: string }) {
  const t = labels[useLanguage()];
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ cursor: Point; offset: Point }>();
  const [natural, setNatural] = useState<Size>();
  const [bounds, setBounds] = useState<Size>();
  const [zoom, setZoom] = useState<number>();
  const [offset, setOffset] = useState<Point>(center);
  const [dragging, setDragging] = useState(false);
  const [failed, fail] = useState(false);
  const fit = bounds && natural ? Math.min(1, Math.max(1, bounds.width - 32) / natural.width,
    Math.max(1, bounds.height - 32) / natural.height) : 1;
  const scale = zoom ?? fit;
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setBounds({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !natural || !bounds) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      const next = Math.min(8, Math.max(.05, scale * Math.exp(-delta * .002)));
      if (next === scale) return;
      const ratio = next / scale;
      const cursorX = event.clientX - rect.left - rect.width / 2;
      const cursorY = event.clientY - rect.top - rect.height / 2;
      setOffset(current => boundedOffset({
        x: cursorX + (current.x - cursorX) * ratio,
        y: cursorY + (current.y - cursorY) * ratio,
      }, natural, bounds, next));
      setZoom(next);
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [bounds, failed, natural, scale]);
  if (failed) return <div className="file-preview-message">
    <p role="alert">{t.failed}</p><SystemOpen workspace={workspace} path={path} />
  </div>;

  function updateZoom(value: number | undefined) {
    setZoom(value === undefined ? value : Math.min(8, Math.max(.05, value)));
    setOffset(center);
  }

  return <section className="file-image-viewer">
    <div className="file-preview-tools file-image-tools">
      <button type="button" aria-label={t.zoomOut} title={t.zoomOut} disabled={!natural || scale <= .05}
        onClick={() => updateZoom(scale / 1.25)}><MinusIcon aria-hidden="true" /></button>
      <span>{Math.round(scale * 100)}%</span>
      <button type="button" aria-label={t.zoomIn} title={t.zoomIn} disabled={!natural || scale >= 8}
        onClick={() => updateZoom(scale * 1.25)}><PlusIcon aria-hidden="true" /></button>
      <button type="button" aria-pressed={zoom === undefined} onClick={() => updateZoom(undefined)}>{t.fit}</button>
      <button type="button" aria-pressed={zoom === 1} onClick={() => updateZoom(1)}>{t.actual}</button>
    </div>
    <div ref={viewport} className="file-image-viewport" data-dragging={dragging} onDoubleClick={() => updateZoom(undefined)}
      onPointerDown={event => {
        if (event.button !== 0 || !natural) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { cursor: { x: event.clientX, y: event.clientY }, offset };
        setDragging(true);
      }}
      onPointerMove={event => {
        if (!drag.current || !natural || !bounds) return;
        const { cursor, offset } = drag.current;
        setOffset(boundedOffset({ x: offset.x + event.clientX - cursor.x, y: offset.y + event.clientY - cursor.y },
          natural, bounds, scale));
      }}
      onLostPointerCapture={() => { drag.current = undefined; setDragging(false); }}>
      <img id="file-image" src={url} alt={path} draggable={false} onError={() => fail(true)}
        onLoad={event => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        style={{
          width: natural?.width, height: natural?.height,
          transform: 'translate(-50%, -50%) translate(' + offset.x + 'px, ' + offset.y + 'px) scale(' + scale + ')',
        }} />
    </div>
  </section>;
}

function boundedOffset(offset: Point, natural: Size, bounds: Size, zoom: number) {
  const x = Math.max(0, (natural.width * zoom - bounds.width) / 2);
  const y = Math.max(0, (natural.height * zoom - bounds.height) / 2);
  return { x: Math.max(-x, Math.min(x, offset.x)), y: Math.max(-y, Math.min(y, offset.y)) };
}

function NativeFile({ url, type, encoding, workspace, path, active, onReload }: Omit<PreviewProps, 'file' | 'onOpenFile' | 'onOpenUrl'> & {
  url: string; type: 'html' | 'pdf'; encoding?: 'invalid' | 'large';
}) {
  const t = labels[useLanguage()];
  const viewport = useRef<HTMLDivElement>(null);
  const [failed, fail] = useState(false);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!active || !node) return;
    let current = true;
    let latest: string | undefined;
    const sync = () => {
      const area = node.getBoundingClientRect();
      const bounds = node.checkVisibility() && !covered(area) && area.width && area.height
        ? { x: area.x, y: area.y, width: area.width, height: area.height } : null;
      const next = JSON.stringify(bounds);
      if (next === latest) return;
      latest = next;
      void window.harness.files.layout(workspace, url, bounds).then(
        ok => { if (current && bounds) fail(!ok); },
        () => { if (current && bounds) fail(true); },
      );
    };
    const resize = new ResizeObserver(sync);
    resize.observe(node);
    const modals = new MutationObserver(sync);
    modals.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['open', 'aria-modal', 'hidden', 'data-workspace-picker-bounds'] });
    window.addEventListener('resize', sync);
    window.addEventListener('scroll', sync, true);
    document.addEventListener('transitionend', sync);
    document.addEventListener('toggle', sync, true);
    sync();
    return () => {
      current = false;
      resize.disconnect();
      modals.disconnect();
      window.removeEventListener('resize', sync);
      window.removeEventListener('scroll', sync, true);
      document.removeEventListener('transitionend', sync);
      document.removeEventListener('toggle', sync, true);
      void window.harness.files.layout(workspace, url, null).catch(() => {});
    };
  }, [active, url, workspace]);

  return <div className="file-native-content">
    {encoding && <p className="file-native-status" role="status">{encoding === 'invalid' ? t.htmlEncoding : t.htmlSize}</p>}
    {type === 'html' && <div className="file-preview-tools file-native-headers">
      <Reload onReload={onReload} /><bdi title={path}>{path}</bdi>
    </div>}
    <div ref={viewport} id="file-native-preview" data-kind={type}>
      {failed && <div className="file-preview-message">
        <p role="alert">{t.nativeFailed}</p>
        <div className="file-preview-tools"><Reload onReload={onReload} /><SystemOpen workspace={workspace} path={path} /></div>
      </div>}
    </div>
  </div>;
}

export function FilePreviewContent({ file, ...source }: PreviewProps) {
  const t = labels[useLanguage()];
  switch (file.type) {
    case 'text':
      return file.format === 'markdown' ? <div className="file-paper-scroll">
        <div className="file-paper"><FileMarkdown text={file.text} {...source} /></div>
      </div> : null;
    case 'image':
      return <ImageViewer key={file.url} url={file.url} workspace={source.workspace} path={source.path} />;
    case 'audio':
    case 'video':
      return <Media key={file.url} url={file.url} type={file.type} {...source} />;
    case 'html':
      return <NativeFile key={file.url} url={file.url} type={file.type} encoding={file.encoding} {...source} />;
    case 'pdf':
      return <NativeFile key={file.url} url={file.url} type={file.type} {...source} />;
    case 'drawio':
    case 'binary':
    case 'large':
    case 'invalid-text':
      return <div className="file-preview-message file-fallback-preview">
        <div className="file-fallback-icon"><WorkspaceFileIcon name={source.path} /></div>
        <h2>{t.unsupported}</h2>
        <p>{file.type === 'invalid-text' ? t.invalidText : file.type === 'large' ? t.large : t.binary}</p>
        <SystemOpen id={source.active ? 'open-file' : undefined} workspace={source.workspace} path={source.path} />
      </div>;
  }
}
