import '@xterm/xterm/css/xterm.css';
import './terminal.css';

import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { AgentTerminalDescription } from '@shared/app/agent-terminal.js';
import type { TerminalTicket } from '@shared/app/terminal.js';
import { AgentShell } from './agent-shell';
import { i18nService } from '@/services/i18n';

const labels = {
  zh: {
    userTerminal: '本地终端', agentTerminal: '助手终端', starting: '正在启动终端…', restart: '重新启动终端',
    exited: '进程已退出，退出码', failed: '终端连接已中断。',
    rejected: '输入未确认，请先检查执行结果。', resize: '无法调整终端尺寸。',
  },
  en: {
    userTerminal: 'Local terminal', agentTerminal: 'Agent terminal', starting: 'Starting terminal…', restart: 'Restart terminal',
    exited: 'Process exited with code', failed: 'Terminal disconnected.',
    rejected: 'Input unconfirmed. Check the result first.', resize: 'Unable to resize the terminal.',
  },
};

type Props = { sessionId: string; workspace?: string; visible: boolean; agentTerminals?: AgentTerminalDescription[] };
const words = () => labels[i18nService.getLanguage()];

// Main owns a single local shell. A reopened tab waits for an abandoned start to release its ticket.
let openingShell = Promise.resolve();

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
    <div className="terminal-content" hidden={!!agent}><LocalShell {...props} visible={props.visible && !agent} /></div>
    {agent && <div className="terminal-content"><AgentShell key={agent.id} sessionId={props.sessionId} terminal={agent} /></div>}
  </div>;
}

function LocalShell({ sessionId, workspace, visible }: Props) {
  const t = words();
  const api = window.harness.terminal;
  const mounted = useRef(false);
  const active = useRef<TerminalTicket>();
  const display = useRef<HTMLDivElement>(null);
  const screen = useRef<XTerm>();
  const [phase, setPhase] = useState<'idle' | 'starting' | 'running' | 'ended'>('idle');
  const [status, setStatus] = useState('');
  const [screenId, setScreenId] = useState('');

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
    setPhase('ended');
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
    term.textarea?.setAttribute('aria-label', words().userTerminal);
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
        if (!ok) setStatus(words().resize);
      });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    resize();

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

  useLayoutEffect(() => {
    if (visible && active.current?.id === screenId) screen.current?.focus();
  }, [visible, screenId]);

  const start = useCallback(() => {
    if (!sessionId || !workspace) return;
    setPhase('starting');
    setStatus('');
    openingShell = openingShell.then(async () => {
      if (!mounted.current) return;
      try {
        const ticket = await api.start(sessionId);
        if (!mounted.current) {
          if (ticket) await api.close(ticket);
          return;
        }
        if (!ticket) {
          finish(words().failed);
          return;
        }
        active.current = ticket;
        setScreenId(ticket.id);
        setPhase('running');
      } catch {
        if (mounted.current) finish(words().failed);
      }
    });
  }, [api, sessionId, workspace, finish]);

  useEffect(() => {
    if (visible && phase === 'idle') start();
  }, [visible, phase, start]);

  return <section className="local-terminal" aria-label={t.userTerminal} data-has-screen={!!screenId}>
    <div className="terminal-screen"><div key={screenId} id="terminal-output" dir="ltr" ref={display} /></div>
    {(status || phase === 'starting') && <div className="terminal-feedback">
      <span role="status">{phase === 'starting' ? t.starting : status}</span>
      {phase === 'ended' && <button type="button" id="terminal-restart" onClick={start}>{t.restart}</button>}
    </div>}
  </section>;
}
