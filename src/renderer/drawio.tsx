import './drawio.css';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Diagram, SaveInput } from '../drawio/contracts.js';
import { i18nService } from './i18n';

const blank = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const copy = {
  zh: {
    title: '未命名图表', loading: '正在加载离线编辑器…', unavailable: '无法加载离线编辑器。',
    open: '打开', retry: '重试', save: '保存', close: '关闭', saving: '正在导出…', saved: '已保存',
    error: '操作失败。请检查文件格式、大小或保存位置。', changed: '未保存',
    discard: '当前图表有未保存的更改，确定放弃吗？',
  },
  en: {
    title: 'Untitled diagram', loading: 'Loading the offline editor…', unavailable: 'Could not load the offline editor.',
    open: 'Open', retry: 'Retry', save: 'Save', close: 'Close', saving: 'Exporting…', saved: 'Saved',
    error: 'Operation failed. Check the format, size or save location.', changed: 'Unsaved',
    discard: 'Discard the unsaved changes in this diagram?',
  },
};

type Format = SaveInput['format'];
type ExportRequest = { id: string; format: Format; phase: 'commit' | 'export'; timer: number; revision: number };

interface CanvasProps {
  diagram?: Diagram;
  onClose(): void;
  onDirtyChange(dirty: boolean): void;
}

export function DrawioCanvas({ diagram, onClose, onDirtyChange }: CanvasProps) {
  // Switching language must not reload the iframe and discard unsaved edits.
  const [lang] = useState(i18nService.getLanguage);
  const t = copy[i18nService.getLanguage()];
  const frame = useRef<HTMLIFrameElement>(null);
  const [current, setCurrent] = useState(() => diagram ?? { title: t.title, xml: blank });
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const ready = phase === 'ready';
  const unavailable = phase === 'failed';
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [saved, setSaved] = useState<Format>();
  const revision = useRef(0);
  const pending = useRef<ExportRequest>();
  const [dirty, setDirty] = useState(false);
  useLayoutEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  function post(message: object) {
    // This frame has an opaque origin. Only its own WindowProxy can reply.
    frame.current?.contentWindow?.postMessage(JSON.stringify(message), '*');
  }

  function load(file: Diagram) {
    post({ action: 'load', xml: file.xml, title: file.title, autosave: 1, saveAndExit: '0' });
  }

  // The embedded editor acknowledges both startup and replacing a document.
  // Unmount a timed-out frame so a late response cannot settle the next load.
  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = window.setTimeout(() => {
      setPhase(current => current === 'loading' ? 'failed' : current);
    }, 20_000);
    return () => clearTimeout(timer);
  }, [phase]);

  function finish(message: string) {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = undefined;
    setNotice(message);
    setBusy(false);
  }

  function save(format: Format) {
    if (busy || !ready || pending.current) return;
    const id = crypto.randomUUID();
    setBusy(true);
    setSaved(undefined);
    setNotice(t.saving);
    pending.current = {
      id, format, phase: 'commit', revision: revision.current,
      timer: window.setTimeout(() => finish(t.error), 20_000),
    };
    post({ action: 'diagram-commit', requestId: id });
  }

  async function persist(request: ExportRequest, data: string) {
    clearTimeout(request.timer);
    pending.current = undefined;
    try {
      if (!await window.harness.drawio.save({ format: request.format, title: current.title, data })) {
        finish(dirty ? t.changed : '');
        return;
      }
      const savedCurrent = request.format === 'drawio' && request.revision === revision.current;
      if (savedCurrent) {
        setDirty(false);
        post({ action: 'status', message: '', modified: false });
      }
      setSaved(request.format);
      finish(!savedCurrent && (dirty || request.revision !== revision.current) ? t.changed : t.saved);
    } catch {
      finish(t.error);
    }
  }

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow ||
          event.origin !== 'null' || typeof event.data !== 'string') return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message?.event === 'load') {
        setPhase(current => current === 'loading' ? (message.error ? 'failed' : 'ready') : current);
        return;
      }
      if (!ready) {
        if (message?.event === 'init') load(current);
        else if (message?.event === 'error') setPhase('failed');
        return;
      }
      if (message?.event === 'autosave' || message?.event === 'diagram-editing') {
        revision.current++;
        setDirty(true);
        setSaved(undefined);
        setNotice(t.changed);
      } else if (message?.event === 'save') {
        save('drawio');
      } else if (message?.event === 'diagram-export' && ['drawio', 'png', 'svg'].includes(message.format)) {
        save(message.format);
      }
      const request = pending.current;
      if (!request) return;
      const format = request.format === 'drawio' ? 'xml' : request.format;
      if (message?.event === 'diagram-committed' && request.phase === 'commit' && message.requestId === request.id) {
        request.phase = 'export';
        request.revision = revision.current;
        post({ action: 'export', format, requestId: request.id, currentPage: true,
          embedImages: true, embedFonts: false, border: 16, scale: 2 });
      } else if (message?.event === 'export' && request.phase === 'export' && message.format === format) {
        let reply = message.message;
        if (typeof reply === 'string') {
          try { reply = JSON.parse(reply); } catch { return; }
        }
        if (reply?.requestId !== request.id) return;
        const data = format === 'xml' ? message.xml : message.data;
        if (typeof data !== 'string') finish(t.error);
        else void persist(request, data);
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  });

  useEffect(() => {
    if (unavailable) return;
    let disposed = false;
    const dark = () => document.documentElement.classList.contains('dark');
    const theme = new MutationObserver(() => post({ action: 'diagram-theme', dark: dark() }));
    theme.observe(document.documentElement, { attributeFilter: ['class'] });
    void window.harness.drawio.url().then(address => {
      if (disposed || !frame.current) return;
      const url = new URL(address);
      url.search = new URLSearchParams({
        embed: '1', proto: 'json', offline: '1', stealth: '1', lockdown: '1', local: '1',
        plugins: '0', ui: 'min', spin: '1', libraries: '1', noSaveBtn: '1', noExitBtn: '1',
        saveAndExit: '0', modified: 'unsavedChanges', lang, dark: dark() ? '1' : '0',
      }).toString();
      frame.current.src = url.href;
    }).catch(() => { if (!disposed) setPhase('failed'); });
    return () => {
      disposed = true;
      theme.disconnect();
      if (pending.current) clearTimeout(pending.current.timer);
    };
  }, [lang, unavailable]);

  const confirmDiscard = () => !dirty || window.confirm(t.discard);
  async function openFile() {
    if (!confirmDiscard()) return;
    setBusy(true);
    try {
      const file = await window.harness.drawio.open();
      if (file) {
        setPhase('loading');
        setCurrent(file);
        setSaved(undefined);
        setDirty(false);
        setNotice('');
        if (ready) load(file);
      }
    } catch {
      setNotice(t.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="drawio-canvas" data-ready={ready} data-dirty={dirty} data-drawio-saved={saved} aria-label="draw.io">
      <header>
        <strong title={current.title}>{current.title}</strong>
        <button id="drawio-open" disabled={phase === 'loading' || busy} onClick={() => void openFile()}>{t.open}</button>
        {(['drawio', 'png', 'svg'] as const).map(format => (
          <button key={format} id={format === 'drawio' ? 'drawio-save' : 'drawio-' + format}
            disabled={!ready || busy} onClick={() => save(format)}>
            {format === 'drawio' ? t.save : format.toUpperCase()}
          </button>
        ))}
        <button id="drawio-close" disabled={busy} aria-label={t.close} title={t.close}
          onClick={() => { if (confirmDiscard()) onClose(); }}>×</button>
      </header>
      {unavailable ? <div role="alert">
        {notice || t.unavailable}
        <button id="drawio-retry" disabled={busy} onClick={() => { setNotice(''); setPhase('loading'); }}>
          {t.retry}
        </button>
      </div> : <>
        {(!ready || notice) && <div role="status">{ready ? notice : t.loading}</div>}
        <iframe ref={frame} title="draw.io" sandbox="allow-scripts" referrerPolicy="no-referrer" />
      </>}
    </section>
  );
}
