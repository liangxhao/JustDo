import {
  AdjustmentsHorizontalIcon, ArrowUpIcon, ChatBubbleOvalLeftIcon, CheckIcon, ChevronDownIcon,
  PencilIcon, RectangleGroupIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';

import {
  type AnnotationPoint, type AnnotationRegion, AnnotationTool, type BrowserAnnotationBridge,
  type BrowserAnnotationElement, type BrowserAnnotationFrame,
} from '@shared/browser/browser-annotation.js';
import { ATTACHMENT_IMAGE_BYTES } from '@shared/protocol.js';
import type { DemoDraft } from '@/features/browser/recording/browser-demonstration';
import { useLanguage } from '@/services/i18n';
import { Dictation } from '@/features/speech/speech';
import './browser-annotation.css';

const labels = {
  zh: {
    inspect: '添加注释', pen: '画笔标注', rectangle: '矩形标注',
    stop: { inspect: '取消添加注释', pen: '取消画笔标注', rectangle: '取消矩形标注' },
    switch: '切换标注方式', menu: '选择标注方式', dismiss: '关闭标注方式菜单',
    failed: '无法标注此网页。请检查页面是否已加载，或含有敏感输入与内嵌网页。',
    missing: '无法检查此网页元素', added: '浏览器标注已加入当前草稿',
    attachFailed: '无法添加标注，请检查图片附件剩余名额。', placeholder: '添加评论…',
    submit: '将标注和评论添加到对话', cancel: '收起评论框', details: '展开 HTML 元素详情',
    title: '网页标注', page: '页面', coordinates: '标记区域', element: '元素', comment: '备注',
    tag: '标签', name: '名称', role: '角色', selector: '选择器', color: '颜色', background: '背景', font: '字体',
  },
  en: {
    inspect: 'Add comment', pen: 'Draw annotation', rectangle: 'Rectangle annotation',
    stop: { inspect: 'Stop adding comments', pen: 'Stop drawing', rectangle: 'Stop rectangle annotation' },
    switch: 'Switch annotation tool', menu: 'Choose annotation tool', dismiss: 'Close annotation tool menu',
    failed: 'Could not annotate this page. Check for loading, sensitive fields or embedded frames.',
    missing: 'Could not inspect this web element', added: 'Browser annotation added to the current draft',
    attachFailed: 'Could not add the annotation. Check the available attachment slots.', placeholder: 'Add a comment…',
    submit: 'Add annotation and comment to chat', cancel: 'Dismiss comment box', details: 'Expand HTML element details',
    title: 'Browser annotation', page: 'Page', coordinates: 'Marked regions', element: 'Element', comment: 'Comment',
    tag: 'Tag', name: 'Name', role: 'Role', selector: 'Selector', color: 'Color', background: 'Background', font: 'Font',
  },
};

const icons = { inspect: ChatBubbleOvalLeftIcon, pen: PencilIcon, rectangle: RectangleGroupIcon };
type Labels = typeof labels.zh;
type Stroke = AnnotationPoint[];
type Gesture = { pointer: number; points: AnnotationPoint[] };

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const formatRegion = ({ x, y, width, height }: AnnotationRegion) =>
  [x, y, width, height].map(value => Math.round(value * 100) + '%').join(', ');

function region(points: Stroke): AnnotationRegion {
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function positionEditor(region: AnnotationRegion, viewport: DOMRect) {
  const width = Math.min(560, viewport.width - 16);
  const center = (region.x + region.width / 2) * viewport.width;
  const left = Math.max(8, Math.min(center - width / 2, viewport.width - width - 8));
  const below = (region.y + region.height) * viewport.height + 10;
  const placement = below + 48 <= viewport.height - 8 ? 'below' : 'above';
  const top = placement === 'below' ? below : Math.max(8, region.y * viewport.height - 56);
  const aboveSpace = top - 8;
  const belowSpace = viewport.height - top - 52;
  const details = aboveSpace >= 180 || aboveSpace >= belowSpace ? 'above' : 'below';
  return { style: { left, top, width }, arrow: Math.max(12, Math.min(center - left - 6, width - 18)),
    placement, details, detailsHeight: Math.max(40, Math.min(180, details === 'above' ? aboveSpace : belowSpace)) };
}

function ToolMenu({ anchor, chosen, choose, dismiss, t }: {
  anchor: HTMLButtonElement; chosen: AnnotationTool; choose(tool: AnnotationTool): void; dismiss(): void; t: Labels;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const box = anchor.parentElement!.getBoundingClientRect();
  const left = Math.max(8, Math.min(box.left, window.innerWidth - 184));
  const top = box.bottom + 134 <= window.innerHeight ? box.bottom + 6 : Math.max(8, box.top - 134);
  useLayoutEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
  }, [anchor]);
  const restoreFocus = () => anchor.focus({ preventScroll: true });
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')];
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      restoreFocus();
      return;
    }
    if (!['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const from = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (from + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length;
    items[index]?.focus();
  }
  return createPortal(<>
    <button className="browser-annotation-dismiss" type="button" aria-label={t.dismiss}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { dismiss(); restoreFocus(); }} tabIndex={-1} />
    <div className="browser-annotation-menu" ref={menu} role="menu" aria-label={t.menu} style={{ left, top }} onKeyDown={move}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) dismiss(); }}>
      {Object.values(AnnotationTool).map(tool => {
        const Icon = icons[tool];
        return <button key={tool} type="button" role="menuitemradio" aria-checked={tool === chosen}
          data-annotation-mode={tool} onClick={() => { choose(tool); restoreFocus(); }}>
          <Icon /><span>{t[tool]}</span>{tool === chosen && <CheckIcon />}
        </button>;
      })}
    </div>
  </>, document.body);
}

function annotatedImage(image: HTMLImageElement, strokes: Stroke[], regions: AnnotationRegion[]) {
  const { naturalWidth: width, naturalHeight: height } = image;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx || !width || !height) return Promise.resolve<Blob | null>(null);
  ctx.drawImage(image, 0, 0);
  ctx.strokeStyle = '#e0442d';
  ctx.fillStyle = 'rgba(224, 68, 45, .12)';
  ctx.lineWidth = Math.max(3, Math.round(width * .005));
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const line of strokes) {
    ctx.beginPath();
    ctx.moveTo(line[0].x * width, line[0].y * height);
    if (line.length === 1) ctx.lineTo(line[0].x * width + .1, line[0].y * height);
    for (const point of line.slice(1)) ctx.lineTo(point.x * width, point.y * height);
    ctx.stroke();
  }
  for (const box of regions) {
    ctx.fillRect(box.x * width, box.y * height, box.width * width, box.height * height);
    ctx.strokeRect(box.x * width, box.y * height, box.width * width, box.height * height);
  }
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .88));
}

function ElementDetails({ item, t, position, maxHeight }: {
  item: BrowserAnnotationElement; t: Labels; position: string; maxHeight: number;
}) {
  const fields = [[t.tag, item.tag], [t.name, item.name], [t.role, item.role], [t.selector, item.selector],
    [t.color, item.color], [t.background, item.background], [t.font, item.font]];
  return <dl className="browser-annotation-details" data-position={position} style={{ maxHeight }}>
    {fields.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

function Stage({ tool, frame, inspect, cancel, add, t }: {
  tool: AnnotationTool; frame: BrowserAnnotationFrame; inspect(point: AnnotationPoint): Promise<BrowserAnnotationElement | undefined>;
  cancel(): void; add(text: string, image: Blob): Promise<boolean>; t: Labels;
}) {
  const base = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pointer = useRef<Gesture>(undefined);
  const serial = useRef(0);
  const hoverTimer = useRef<number>(undefined);
  const alive = useRef(true);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [regions, setRegions] = useState<AnnotationRegion[]>([]);
  const [drawing, setDrawing] = useState<Stroke>();
  const [hovered, setHovered] = useState<BrowserAnnotationElement>();
  const [selected, setSelected] = useState<BrowserAnnotationElement>();
  const [activeRegion, setRegion] = useState<AnnotationRegion>();
  const [editor, showEditor] = useState(false);
  const [details, showDetails] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState('');
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; window.clearTimeout(hoverTimer.current); };
  }, []);
  useLayoutEffect(() => {
    if (editor) input.current?.focus();
  }, [editor, activeRegion]);
  useEffect(() => {
    const surface = stage.current!;
    const { width, height } = surface.getBoundingClientRect();
    const observer = new ResizeObserver(() => {
      const next = surface.getBoundingClientRect();
      if (Math.abs(next.width - width) > 1 || Math.abs(next.height - height) > 1) cancel();
    });
    observer.observe(surface);
    return () => observer.disconnect();
  }, [cancel]);

  function point(event: { clientX: number; clientY: number; currentTarget: SVGSVGElement }): AnnotationPoint {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
  }
  async function inspectPoint(location: AnnotationPoint, commit: boolean) {
    const version = ++serial.current;
    if (commit) fail('');
    const item = await inspect(location).catch(() => undefined);
    if (!alive.current || serial.current !== version) return;
    setHovered(item);
    if (!commit) return;
    if (!item) { fail(t.missing); return; }
    setSelected(item);
    setRegion(item.rect);
    showDetails(false);
    showEditor(true);
  }
  function down(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || busy || tool === AnnotationTool.Inspect) return;
    const points = [point(event)];
    pointer.current = { pointer: event.pointerId, points };
    setDrawing(points);
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const location = point(event);
    const gesture = pointer.current;
    if (gesture?.pointer === event.pointerId) {
      if (tool === AnnotationTool.Rectangle) gesture.points[1] = location;
      else if (gesture.points.length < 2048) gesture.points.push(location);
      setDrawing([...gesture.points]);
    } else if (tool === AnnotationTool.Inspect && !selected) {
      ++serial.current;
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = window.setTimeout(() => void inspectPoint(location, false), 120);
    }
  }
  function up(event: PointerEvent<SVGSVGElement>) {
    const gesture = pointer.current;
    if (gesture?.pointer !== event.pointerId) return;
    const location = point(event);
    const box = region([...gesture.points, location]);
    pointer.current = undefined;
    setDrawing(undefined);
    if (tool === AnnotationTool.Pen) {
      if (strokes.length >= 16) return;
      setStrokes([...strokes, [...gesture.points, location]]);
    } else {
      if (regions.length >= 16 || box.width < .005 || box.height < .005) return;
      setRegions([...regions, box]);
      const version = ++serial.current;
      setSelected(undefined);
      void inspect({ x: box.x + box.width / 2, y: box.y + box.height / 2 }).then(item => {
        if (alive.current && serial.current === version) setSelected(item);
      }, () => {});
    }
    fail('');
    setRegion(box);
    showDetails(false);
    showEditor(true);
  }
  async function submit() {
    if (!base.current || busy || !comment.trim() || !activeRegion) return;
    setBusy(true);
    fail('');
    try {
      const boxes = tool === AnnotationTool.Inspect ? [activeRegion] : regions;
      const image = await annotatedImage(base.current, strokes, boxes);
      if (!alive.current) return;
      if (!image || image.size > ATTACHMENT_IMAGE_BYTES) throw new Error('Invalid annotation image');
      const marked = [...boxes, ...strokes.map(region)].map(formatRegion).join(' / ');
      const text = ['[' + t.title + ']', t.page + ' ' + [frame.address, frame.title].filter(Boolean).join(' · '),
        t.coordinates + ' (' + marked + ')', ...(selected ? [t.element + ' ' + selected.selector +
          (selected.name ? ' · ' + selected.name : '')] : []), t.comment + ' ' + comment.trim()].join('\n');
      if (!await add(text, image) && alive.current) fail(t.attachFailed);
    } catch {
      if (alive.current) fail(t.attachFailed);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const corners = [...regions, ...(drawing && tool === AnnotationTool.Rectangle ? [region(drawing)] : [])];
  const highlight = tool === AnnotationTool.Inspect ? selected ?? hovered : undefined;
  const lines = [...strokes, ...(drawing && tool === AnnotationTool.Pen ? [drawing] : [])];
  const viewport = activeRegion && stage.current?.getBoundingClientRect();
  const anchor = activeRegion && viewport && positionEditor(activeRegion, viewport);
  return <div ref={stage} className="browser-annotation-stage" data-mode={tool}>
    <img ref={base} src={frame.image} alt="" draggable={false} />
    <svg className="browser-annotation-surface" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true"
      onClick={event => {
        if (tool !== AnnotationTool.Inspect || busy) return;
        window.clearTimeout(hoverTimer.current);
        void inspectPoint(point(event), true);
      }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => {
        pointer.current = undefined;
        setDrawing(undefined);
      }} onPointerLeave={() => {
        ++serial.current;
        window.clearTimeout(hoverTimer.current);
        setHovered(undefined);
      }}>
      {lines.map((line, index) => {
        const points = line.map(({ x, y }) => `${x * 1000},${y * 1000}`).join(' ');
        return <polyline key={index} points={points + (line.length === 1 ? ' ' + points : '')} />;
      })}
      {corners.map((box, index) => <rect key={index} x={box.x * 1000} y={box.y * 1000} width={box.width * 1000} height={box.height * 1000} />)}
      {highlight && <rect data-highlight={selected ? 'selected' : 'hovered'} x={highlight.rect.x * 1000}
        y={highlight.rect.y * 1000} width={highlight.rect.width * 1000} height={highlight.rect.height * 1000} />}
    </svg>
    {editor && anchor && <form className="browser-annotation-editor" data-placement={anchor.placement} style={anchor.style} onSubmit={event => {
      event.preventDefault();
      void submit();
    }}>
      {details && selected && <ElementDetails item={selected} t={t} position={anchor.details} maxHeight={anchor.detailsHeight} />}
      <span className="browser-annotation-arrow" aria-hidden="true" style={{ left: anchor.arrow }} />
      <div className="browser-annotation-editor-row">
        <button type="button" disabled={!selected || busy} aria-label={t.details} title={t.details} aria-expanded={details}
          onClick={() => showDetails(!details)}><AdjustmentsHorizontalIcon /></button>
        <input required id="browser-annotation-comment" ref={input} maxLength={2000} value={comment} disabled={busy}
          aria-label={t.placeholder} placeholder={t.placeholder} onChange={event => setComment(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }} />
        {!busy && <Dictation id="browser-annotation-dictate" append={value => setComment(current =>
          (current.trimEnd() + (current.trim() ? ' ' : '') + value.trim()).slice(0, 2000))} />}
        <button type="submit" className="browser-annotation-apply" disabled={!comment.trim() || busy}
          aria-label={t.submit} title={t.submit}><ArrowUpIcon /></button>
        <button type="button" aria-label={t.cancel} title={t.cancel} disabled={busy}
          onClick={() => { showEditor(false); showDetails(false); fail(''); }}><XMarkIcon /></button>
      </div>
    </form>}
    {failure && <div className="browser-annotation-stage-error" role="alert">{failure}</div>}
  </div>;
}

interface ActiveFrame { id: string; sessionId: string; frame: BrowserAnnotationFrame }

export function useBrowserAnnotation({ id, sessionId, url, revision, available, bridge, onDraft, prepareCapture }: {
  id?: string; sessionId: string; url?: string; revision?: number; available: boolean; bridge: BrowserAnnotationBridge; onDraft: DemoDraft;
  prepareCapture(): Promise<(() => boolean) | undefined>;
}) {
  const t = labels[useLanguage()];
  const [chosen, choose] = useState<AnnotationTool>(AnnotationTool.Inspect);
  const [anchor, setMenu] = useState<HTMLButtonElement>();
  const [pending, setPending] = useState(false);
  const [view, show] = useState<ActiveFrame>();
  const [notification, notify] = useState<{ text: string; error?: true }>();
  const current = useRef<ActiveFrame>(undefined);
  const actionButton = useRef<HTMLButtonElement>(null);
  const epoch = useRef(0);
  const finish = useCallback(() => {
    epoch.current++;
    const active = current.current;
    current.current = undefined;
    if (active) void bridge.end(active.id, active.frame.revision).catch(() => {});
  }, [bridge]);
  const cancel = useCallback(() => {
    finish();
    setPending(false);
    show(undefined);
  }, [finish]);
  useLayoutEffect(() => {
    setMenu(undefined);
    setPending(false);
    show(undefined);
    notify(undefined);
    return finish;
  }, [id, sessionId, url, revision, available, finish]);
  useEffect(() => {
    if (!anchor && !view) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      if (anchor) setMenu(undefined);
      else {
        cancel();
        actionButton.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [anchor, cancel, view]);
  useEffect(() => {
    if (!notification) return;
    const timer = window.setTimeout(() => notify(undefined), 4500);
    return () => window.clearTimeout(timer);
  }, [notification]);
  async function activate(tool: AnnotationTool, fromMenu: boolean) {
    choose(tool);
    if (fromMenu) flushSync(() => setMenu(undefined));
    notify(undefined);
    if (view) {
      if (!fromMenu) cancel();
      return;
    }
    if (!available || !id || revision === undefined || pending) return;
    const stamp = ++epoch.current;
    setPending(true);
    let frame: BrowserAnnotationFrame | undefined;
    try {
      const matchesViewport = await prepareCapture();
      if (epoch.current !== stamp) return;
      if (!matchesViewport?.()) throw new Error('The browser annotation viewport is covered');
      frame = await bridge.start(id, revision);
      if (epoch.current !== stamp) return;
      if (!frame) throw new Error('No browser annotation image');
      const image = new Image();
      image.src = frame.image;
      await image.decode();
      if (epoch.current !== stamp) return;
      if (!matchesViewport()) throw new Error('The browser annotation viewport changed');
      const active = { id, sessionId, frame };
      current.current = active;
      show(active);
      frame = undefined;
    } catch {
      if (epoch.current === stamp) notify({ text: t.failed, error: true });
    } finally {
      if (frame) void bridge.end(id, frame.revision).catch(() => {});
      if (epoch.current === stamp) setPending(false);
    }
  }
  const Icon = icons[chosen];
  const action = view ? t.stop[chosen] : t[chosen];
  const toolbar = <div className="browser-annotation-tools" data-testid="browser-annotation-tool-group">
    <button id="browser-annotation-button" ref={actionButton} type="button" aria-label={action} title={action} aria-pressed={!!view}
      disabled={!available || pending} onClick={() => void activate(chosen, false)}><Icon /></button>
    <button id="browser-annotation-switch" type="button" aria-label={t.switch} title={t.switch}
      aria-haspopup="menu" aria-expanded={!!anchor} disabled={!available || pending}
      onClick={event => setMenu(anchor ? undefined : event.currentTarget)}><ChevronDownIcon /></button>
    {anchor && <ToolMenu anchor={anchor} chosen={chosen} choose={tool => void activate(tool, true)} dismiss={() => setMenu(undefined)} t={t} />}
    {notification && <span className="browser-annotation-feedback" role={notification.error ? 'alert' : 'status'}>
      {notification.text}
    </span>}
  </div>;
  const overlay = view && <Stage key={chosen + view.frame.revision} tool={chosen} frame={view.frame} t={t} cancel={cancel}
    inspect={point => bridge.inspect(view.id, view.frame.revision, point)}
    add={async (text, image) => {
      const bytes = await image.arrayBuffer();
      if (current.current !== view) return false;
      const files = await window.harness.importAttachments(view.sessionId, [{ name: 'browser-annotation.jpg', bytes }]);
      if (current.current !== view) {
        for (const file of files) void window.harness.detach(file.token).catch(() => {});
        return false;
      }
      if (!files.length) return false;
      onDraft(text, files);
      cancel();
      notify({ text: t.added });
      return true;
    }} />;
  return { toolbar, overlay, active: !!view };
}
