import '@xterm/xterm/css/xterm.css';
import './terminal.css';

import { ArrowUpIcon, CommandLineIcon, StopIcon, TrashIcon } from '@heroicons/react/24/outline';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import type { AgentTerminalDescription } from '@shared/app/agent-terminal.js';
import { MAX_LINE, type TerminalTicket } from '@shared/app/terminal.js';
import { AgentShell } from './agent-shell';
import { i18nService } from '@/services/i18n';

const labels = {
  zh: {
    title: '本地终端', choose: '请先在工作区选择目录。', start: '启动终端', stop: '终止进程', clear: '清屏',
    warning: '命令以你的系统权限直接执行，可影响工作目录外的文件。请勿输入密码或密钥。',
    input: '输入一行命令', send: '发送到终端', stopped: '已停止', exited: '进程已退出，退出码',
    failed: '终端连接已中断。', rejected: '输入未确认，请先检查执行结果。', single: '请一次输入一行纯文本。',
    starting: '正在启动…', resize: '无法调整终端尺寸。',
    userTerminal: '本地终端', agentTerminal: '助手终端',
  },
  en: {
    title: 'Local terminal', choose: 'Choose a workspace folder first.', start: 'Start terminal', stop: 'End process',
    clear: 'Clear screen', warning: 'Commands run with your system privileges and may affect files outside the workspace. Do not enter passwords or keys.',
    input: 'Enter one line', send: 'Send to terminal', stopped: 'Stopped', exited: 'Process exited with code',
    failed: 'Terminal disconnected.', rejected: 'Input unconfirmed. Check the result first.',
    single: 'Enter one line of plain text at a time.', starting: 'Starting…', resize: 'Unable to resize the terminal.',
    userTerminal: 'Local terminal', agentTerminal: 'Agent terminal',
  },
};

type Props = { sessionId: string; workspace?: string; agentTerminals?: AgentTerminalDescription[] };
const words = () => labels[i18nService.getLanguage()];

export function Terminal(props: Props) {
  return <TerminalPanel key={props.sessionId + ':' + props.workspace} {...props} />;
}

function TerminalPanel(props: Props) {
  const t = words();
  const agentTerminals = props.agentTerminals ?? [];
  const [selected, setSelected] = useState<string>();
  const agent = agentTerminals.find(item => item.id === selected);
  return <div className="terminal-panel">
    {agentTerminals.length > 0 && <div className="terminal-selection" aria-label={t.agentTerminal}>
      <button type="button" aria-pressed={!agent} onClick={() => setSelected(undefined)}>{t.userTerminal}</button>
      {agentTerminals.map(item => <button type="button" aria-pressed={item.id === agent?.id} key={item.id}
        title={item.title} onClick={() => setSelected(item.id)}>{item.title}</button>)}
    </div>}
    <div className="terminal-content" hidden={!!agent}><LocalShell {...props} /></div>
    {agent && <div className="terminal-content"><AgentShell key={agent.id} sessionId={props.sessionId} terminal={agent} /></div>}
  </div>;
}

function LocalShell({ sessionId, workspace }: Props) {
  const t = words();
  const api = window.harness.terminal;
  const mounted = useRef(false);
  const active = useRef<TerminalTicket>();
  const display = useRef<HTMLDivElement>(null);
  const screen = useRef<XTerm>();
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<string[]>([]);
  const cursor = useRef(0);
  const [shell, setShell] = useState('');
  const [status, setStatus] = useState('');
  const [starting, setStarting] = useState(false);
  const [sending, setSending] = useState(false);
  const [screenId, setScreenId] = useState('');
  const [dimensions, setDimensions] = useState('');
  const [line, setLine] = useState('');

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const ticket = active.current;
      active.current = undefined;
      if (ticket) void api.close(ticket).catch(() => {});
    };
  }, [api]);

  const finish = useCallback((message: string) => {
    active.current = undefined;
    if (screen.current) screen.current.options.disableStdin = true;
    history.current = [];
    cursor.current = 0;
    setLine('');
    setShell('');
    setSending(false);
    setStatus(message);
  }, []);

  useLayoutEffect(() => {
    const box = display.current;
    const ticket = active.current;
    if (!box || !ticket || ticket.id !== screenId) return;
    const term = new XTerm({
      fontFamily: 'Consolas, ui-monospace, monospace', fontSize: 13, lineHeight: 1.2, scrollback: 2000,
      theme: { background: '#192231', foreground: '#e3e9f4' }, linkHandler: { activate() {} },
    });
    const fit = new FitAddon();
    screen.current = term;
    term.loadAddon(fit);
    term.open(box);
    term.attachCustomKeyEventHandler(event => {
      // Control sequences belong to the foreground program, not the desktop shortcuts.
      event.stopPropagation();
      return true;
    });
    term.onData(data => {
      if (active.current !== ticket) return;
      void api.write(ticket, data).catch(() => false).then(ok => {
        if (!ok && active.current === ticket) setStatus(words().rejected);
      });
    });
    let last = '';
    const resize = () => {
      if (!box.clientWidth || !box.clientHeight || active.current !== ticket) return;
      fit.fit();
      const { cols, rows } = term;
      const size = cols + ' × ' + rows;
      if (last === size) return;
      last = size;
      void api.resize(ticket, { cols, rows }).catch(() => false).then(ok => {
        if (active.current !== ticket || last !== size) return;
        if (ok) setDimensions(size);
        else setStatus(words().resize);
      });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    resize();
    term.focus();

    const read = async () => {
      try {
        while (active.current === ticket) {
          const result = await api.read(ticket);
          if (active.current !== ticket) return;
          // Do not drain another batch until xterm has parsed the previous one.
          if (result.text) await new Promise<void>(resolve => term.write(result.text, resolve));
          if (active.current !== ticket) return;
          if (result.exited) {
            finish(result.code === null ? words().failed : words().exited + ' ' + result.code);
            return;
          }
        }
      } catch {
        if (active.current !== ticket) return;
        finish(words().failed);
        void api.close(ticket).catch(() => {});
      }
    };
    void read();
    return () => {
      observer.disconnect();
      term.dispose();
      screen.current = undefined;
    };
  }, [api, screenId, finish]);

  async function start() {
    if (starting || active.current || !sessionId || !workspace) return;
    setStarting(true);
    setStatus('');
    try {
      const ticket = await api.start(sessionId);
      if (!ticket) {
        if (mounted.current) setStatus(t.failed);
        return;
      }
      if (!mounted.current) {
        await api.close(ticket);
        return;
      }
      active.current = ticket;
      setScreenId(ticket.id);
      setDimensions('');
      setShell(ticket.shell);
    } catch {
      if (mounted.current) setStatus(t.failed);
    } finally {
      if (mounted.current) setStarting(false);
    }
  }

  async function send() {
    const ticket = active.current;
    if (!ticket || sending) return;
    if (/\p{Cc}/u.test(line)) { setStatus(t.single); return; }
    setSending(true);
    setStatus('');
    try {
      const accepted = await api.write(ticket, line + '\r');
      if (active.current !== ticket) return;
      if (!accepted) { setStatus(t.rejected); return; }
      if (line && history.current.at(-1) !== line) history.current = [...history.current.slice(-49), line];
      cursor.current = history.current.length;
      setLine(current => current === line ? '' : current);
      input.current?.focus();
    } catch {
      if (active.current === ticket) setStatus(t.rejected);
    } finally {
      if (active.current === ticket) setSending(false);
    }
  }

  return <section className="local-terminal" aria-label={t.title}>
    <div className="terminal-bar">
      <CommandLineIcon /><strong>{shell || t.title}</strong>
      {shell && <small id="terminal-size">{dimensions}</small>}
      {screenId && <button title={t.clear} aria-label={t.clear} onClick={() => screen.current?.clear()}><TrashIcon /></button>}
      {shell && <button id="terminal-stop" title={t.stop} aria-label={t.stop} onClick={() => {
        const ticket = active.current;
        if (!ticket) return;
        finish(t.stopped);
        void api.close(ticket).catch(() => { if (mounted.current && !active.current) setStatus(t.failed); });
      }}><StopIcon /></button>}
    </div>
    {workspace ? <bdi title={workspace} dir="ltr">{workspace}</bdi> : <p>{t.choose}</p>}
    <p>{t.warning}</p>
    {!shell && <button id="terminal-start" disabled={!sessionId || !workspace || starting} onClick={start}>
      {starting ? t.starting : t.start}
    </button>}
    {screenId && <div className="terminal-screen"><div key={screenId} id="terminal-output" dir="ltr" ref={display} /></div>}
    {status && <p role="status">{status}</p>}
    {shell && <div className="terminal-line">
      <textarea id="terminal-input" rows={1} aria-label={t.input} placeholder={t.input} maxLength={MAX_LINE}
        spellCheck={false} autoComplete="off" autoCapitalize="off" value={line}
        onChange={event => setLine(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            if (!event.repeat) void send();
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            cursor.current = Math.max(0, Math.min(history.current.length,
              cursor.current + (event.key === 'ArrowUp' ? -1 : 1)));
            setLine(history.current[cursor.current] ?? '');
          }
        }} />
      <button id="terminal-send" title={t.send} aria-label={t.send} disabled={sending} onClick={send}><ArrowUpIcon /></button>
    </div>}
  </section>;
}
