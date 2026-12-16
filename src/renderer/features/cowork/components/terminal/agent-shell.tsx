import { CommandLineIcon, StopIcon } from '@heroicons/react/24/outline';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import { useLayoutEffect, useRef, useState } from 'react';

import type { AgentTerminalDescription } from '@shared/app/agent-terminal.js';
import { i18nService } from '@/services/i18n';

const labels = {
  zh: {
    title: '助手终端', agent: '助手控制，输入即接管', user: '你正在控制，助手仍可读取输出',
    released: '你正在控制', handBack: '交还助手', close: '终止进程',
    confirm: '前台程序可能会接收助手的输入。', accept: '确认交还', cancel: '取消',
    exited: '进程已退出', failed: '终端连接已中断。', rejected: '输入未确认，请先检查终端。',
  },
  en: {
    title: 'Agent terminal', agent: 'Agent controls this terminal. Type to take over.',
    user: 'You are in control. The agent can still read the output.', released: 'You are in control',
    handBack: 'Return to agent', close: 'End process',
    confirm: 'The foreground program may receive agent input.', accept: 'Confirm return', cancel: 'Cancel',
    exited: 'Process exited', failed: 'Terminal disconnected.', rejected: 'Input unconfirmed. Check the terminal first.',
  },
};

export function AgentShell({ sessionId, terminal }: { sessionId: string; terminal: AgentTerminalDescription }) {
  const t = labels[i18nService.getLanguage()];
  const { id } = terminal;
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'failed' | 'rejected'>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const api = window.harness.terminal;

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const attachment = crypto.randomUUID();
    const binding = { id, attachment };
    let live = true;
    let connected = false;
    let lastSize = '';
    let key: string | undefined;
    let textGestureAt = -Infinity;
    const term = new XTerm({
      fontFamily: 'Consolas, ui-monospace, monospace', fontSize: 13, lineHeight: 1.2, scrollback: 1000,
      theme: { background: '#192231', foreground: '#e3e9f4' }, linkHandler: { activate() {} }, disableStdin: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    term.textarea?.setAttribute('aria-label', labels[i18nService.getLanguage()].title);
    const userInput = (event: Event) => { if (event.isTrusted) textGestureAt = performance.now(); };
    const gestures = ['beforeinput', 'paste', 'compositionend', 'drop'];
    for (const event of gestures) element.addEventListener(event, userInput, true);
    term.attachCustomKeyEventHandler(event => {
      event.stopPropagation();
      return true;
    });
    term.onKey(event => { key = event.domEvent.isTrusted ? event.key : undefined; });
    term.onData(data => {
      if (!connected || !live) return;
      // Keyboard data matches the same xterm onKey callback. Pasted and IME text
      // has a separate gesture, and device or mouse reports never take control.
      const textInput = performance.now() - textGestureAt < 250 &&
        (!data.startsWith('\x1b') || data.startsWith('\x1b[200~'));
      const typed = data === key || textInput;
      key = undefined;
      if (textInput) textGestureAt = -Infinity;
      void api.agent(sessionId, { type: 'write', ...binding, data, typed })
        .catch(() => { if (live) setStatus('rejected'); });
    });
    const resize = () => {
      if (!live || !connected || !element.clientWidth || !element.clientHeight) return;
      fit.fit();
      const cols = Math.min(500, Math.max(2, term.cols));
      const rows = Math.min(200, Math.max(1, term.rows));
      const size = cols + 'x' + rows;
      if (lastSize === size) return;
      lastSize = size;
      void api.agent(sessionId, { type: 'resize', ...binding, size: { cols, rows } }).catch(() => {});
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const detach = () => api.agent(sessionId, { type: 'detach', ...binding }).catch(() => {});
    const write = (data: string) => new Promise<void>(resolve => term.write(data, resolve));
    const read = async () => {
      try {
        const attached = await api.agent(sessionId, { type: 'attach', ...binding });
        if (!live) { await detach(); return; }
        if (attached.type !== 'accepted') { setStatus('failed'); return; }
        while (live) {
          const result = await api.agent(sessionId, { type: 'read', ...binding });
          if (!live) return;
          if (result.type !== 'frame') break;
          const { frame } = result;
          if (frame.type === 'snapshot') {
            term.resize(frame.size.cols, frame.size.rows);
            await write(frame.screen);
            if (!live) return;
            term.options.disableStdin = !frame.writable;
            connected = true;
            resize();
          } else if (frame.type === 'output') {
            await write(frame.data);
          } else if (frame.type === 'state') {
            term.options.disableStdin = !frame.writable;
          } else if (frame.refusal) {
            setStatus('rejected');
          }
        }
      } catch {
        if (live) setStatus('failed');
      } finally {
        connected = false;
        if (live) {
          term.options.disableStdin = true;
          await detach();
        }
      }
    };
    void read();
    return () => {
      live = false;
      observer.disconnect();
      for (const event of gestures) element.removeEventListener(event, userInput, true);
      term.dispose();
      void detach();
    };
  }, [api, id, sessionId]);

  async function handBack(confirmed: boolean) {
    setBusy(true);
    try {
      const result = await api.agent(sessionId, { type: 'handBack', id, confirmed });
      setConfirming(result.type === 'handBack' && result.result === 'needs-confirmation');
      if (result.type !== 'handBack' || result.result === 'unavailable') setStatus('rejected');
    } catch { setStatus('failed'); }
    finally { setBusy(false); }
  }

  async function close() {
    setBusy(true);
    try { await api.agent(sessionId, { type: 'close', id }); }
    catch { setStatus('failed'); }
    finally { setBusy(false); }
  }

  return <section className="local-terminal" aria-label={t.title}>
    <div className="terminal-bar">
      <CommandLineIcon /><strong>{terminal.title}</strong>
      {terminal.control === 'user' && !terminal.agentReleased && terminal.state === 'running' &&
        <button type="button" disabled={busy} onClick={() => void handBack(false)}>{t.handBack}</button>}
      <button type="button" disabled={busy} title={t.close} aria-label={t.close} onClick={() => void close()}><StopIcon /></button>
    </div>
    {terminal.state === 'running' && <p>{terminal.control === 'agent' ? t.agent : terminal.agentReleased ? t.released : t.user}</p>}
    {terminal.state === 'exited' && <p>{t.exited}{terminal.exitCode === null ? '' : ' ' + terminal.exitCode}</p>}
    {confirming && <div className="terminal-line">
      <p>{t.confirm}</p>
      <button type="button" disabled={busy} onClick={() => void handBack(true)}>{t.accept}</button>
      <button type="button" disabled={busy} onClick={() => setConfirming(false)}>{t.cancel}</button>
    </div>}
    <div className="terminal-screen"><div dir="ltr" ref={box} /></div>
    {(status || terminal.state === 'failed') && <p role="status">{status ? t[status] : t.failed}</p>}
  </section>;
}
