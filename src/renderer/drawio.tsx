import './drawio.css';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { CanvasReply, Diagram, SaveInput } from '../drawio/contracts.js';
import { i18nService } from './i18n';

const blank = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const copy = {
  zh: {
    title: '未命名图表', loading: '正在加载离线编辑器…', unavailable: '无法加载离线编辑器。',
    open: '打开', retry: '重试', save: '保存', close: '关闭', saving: '正在导出…', saved: '已保存',
    error: '操作失败。请检查文件格式、大小或保存位置。', changed: '未保存',
    discard: '当前图表有未保存的更改，确定放弃吗？',
    undo: '还原修改前的图表', updated: '助手已更新画布，尚未保存。', restore: '还原到助手修改前的图表？之后的编辑将被替换。',
    uncertain: '请确认当前画布是否已更新。必要时可还原。',
  },
  en: {
    title: 'Untitled diagram', loading: 'Loading the offline editor…', unavailable: 'Could not load the offline editor.',
    open: 'Open', retry: 'Retry', save: 'Save', close: 'Close', saving: 'Exporting…', saved: 'Saved',
    error: 'Operation failed. Check the format, size or save location.', changed: 'Unsaved',
    discard: 'Discard the unsaved changes in this diagram?',
    undo: 'Restore previous diagram', updated: 'Assistant changes are unsaved.', restore: 'Restore the diagram from before the assistant edit? This will replace subsequent edits.',
    uncertain: 'Check the canvas for changes. You can restore the previous version.',
  },
};

type Format = SaveInput['format'];
type CanvasOperation = {
  id: string;
  commit(previous: string): Promise<void>;
  finish(result?: { ok: boolean; xml?: string }): void;
};
type ExportRequest = { id: string; format: Format; phase: 'commit' | 'export'; timer: number; revision: number };

interface CanvasProps {
  diagram?: Diagram;
  sessionId: string;
  runId?: string;
  active: boolean;
  onClose(): void;
  onDirtyChange(dirty: boolean): void;
  onBusyChange(busy: boolean): void;
}

export function DrawioCanvas({ diagram, sessionId, runId, active, onClose, onDirtyChange, onBusyChange }: CanvasProps) {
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
  const [backup, setBackup] = useState<string>();
  const [applying, setApplying] = useState(false);
  const operation = useRef<CanvasOperation>();
  const [dirty, setDirty] = useState(false);
  useLayoutEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useLayoutEffect(() => { onBusyChange(busy || applying); }, [busy, applying, onBusyChange]);

  function post(message: object) {
    // This frame has an opaque origin. Only its own WindowProxy can reply.
    frame.current?.contentWindow?.postMessage(JSON.stringify(message), '*');
  }

  function load(file: Diagram) {
    post({ action: 'load', xml: file.xml, title: file.title, autosave: 1, saveAndExit: '0' });
  }

  useLayoutEffect(() => {
    if (!active || !sessionId || !runId || !ready || busy) return;
    const canvasId = crypto.randomUUID();
    const view = () => ({ canvasId, title: current.title, revision: revision.current });
    const watch = window.harness.drawio.watch(async request => {
      if (request.sessionId !== sessionId || request.runId !== runId || Date.now() >= request.expiresAt ||
          operation.current || pending.current || !frame.current?.checkVisibility()) return null;
      if (request.action === 'inspect') return view();
      if (request.view.canvasId !== canvasId || request.view.revision !== revision.current) return null;
      return new Promise<CanvasReply | null>(resolve => {
        const timer = window.setTimeout(() => finish(), Math.max(0, request.expiresAt - Date.now()));
        const finish: CanvasOperation['finish'] = result => {
          if (operation.current?.id !== request.id) return;
          clearTimeout(timer);
          operation.current = undefined;
          setApplying(false);
          if (!result?.ok) return resolve(null);
          if (request.action === 'read') return resolve({ ...view(), xml: result.xml });
          revision.current++;
          setNotice(t.updated);
          resolve(view());
        };
        async function commit(previous: string) {
          if (request.action !== 'replace' || typeof previous !== 'string') return finish();
          const expiresAt = await window.harness.drawio.commit(request.id).catch(() => 0);
          if (operation.current?.id !== request.id || Date.now() >= expiresAt ||
              request.view.revision !== revision.current || !frame.current?.checkVisibility()) return finish();
          // Preserve a restore point even if the Host stops before the final acknowledgement.
          setBackup(previous);
          setDirty(true);
          setSaved(undefined);
          setNotice(t.uncertain);
          post({ canvasAction: 'replace', id: request.id, version: request.version, expiresAt, xml: request.xml });
        }
        operation.current = { id: request.id, commit, finish };
        setApplying(true);
        post({ canvasAction: request.action === 'read' ? 'read' : 'check',
          id: request.id, version: request.version, expiresAt: request.expiresAt });
      });
    });
    return () => {
      watch();
      operation.current?.finish();
    };
  }, [active, sessionId, runId, current.title, ready, busy, t]);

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
    if (busy || !ready || pending.current || operation.current) return;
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
      if (message?.event === 'diagram-checked' && operation.current?.id === message.requestId) {
        void operation.current?.commit(message.previous);
        return;
      }
      if (message?.event === 'diagram-result' && operation.current?.id === message.requestId) {
        operation.current?.finish(message);
        return;
      }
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
    if (operation.current) return;
    if (!confirmDiscard()) return;
    setBusy(true);
    try {
      const file = await window.harness.drawio.open();
      if (file) {
        setPhase('loading');
        setCurrent(file);
        setBackup(undefined);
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
        <button id="drawio-open" disabled={phase === 'loading' || busy || applying} onClick={() => void openFile()}>{t.open}</button>
        {(['drawio', 'png', 'svg'] as const).map(format => (
          <button key={format} id={format === 'drawio' ? 'drawio-save' : 'drawio-' + format}
            disabled={!ready || busy || applying} onClick={() => save(format)}>
            {format === 'drawio' ? t.save : format.toUpperCase()}
          </button>
        ))}
        <button id="drawio-close" disabled={busy || applying} aria-label={t.close} title={t.close}
          onClick={onClose}>×</button>
      </header>
      {unavailable ? <div role="alert">
        {notice || t.unavailable}
        <button id="drawio-retry" disabled={busy} onClick={() => { setNotice(''); setPhase('loading'); }}>
          {t.retry}
        </button>
      </div> : <>
        {(!ready || notice || backup) && <div role="status">{ready ? notice : t.loading}
          {backup && <button id="drawio-revert" disabled={!ready || busy || applying} onClick={() => {
            if (!window.confirm(t.restore)) return;
            const file = { title: current.title, xml: backup };
            setPhase('loading');
            setCurrent(file);
            setBackup(undefined);
            setDirty(true);
            setSaved(undefined);
            setNotice(t.changed);
            load(file);
          }}>{t.undo}</button>}
        </div>}
        <iframe ref={frame} title="draw.io" sandbox="allow-scripts" referrerPolicy="no-referrer" />
      </>}
    </section>
  );
}
