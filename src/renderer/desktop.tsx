import './desktop.css';
import './dialogs.css';

import {
  ArrowUpIcon, ArrowUpRightIcon, ChevronDownIcon, FolderIcon, ShareIcon,
} from '@heroicons/react/24/outline';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import logo from '../../resources/icons/logo.png';
import type { Diagram } from '../drawio/contracts.js';
import { type ModelInfo, type SelectedAttachment, Status } from '../protocol.js';
import { AttachButton, attachmentError, AttachmentList } from './attachments';
import { Catalog } from './catalog';
import { Conversation } from './conversation';
import { Dictation } from './speech';
import { DrawioCanvas } from './drawio';
import { ComposerColumn, NewPanelIcon, ProjectPicker } from './home';
import { i18nService } from './i18n';
import { Questions } from './questions';
import { Settings } from './settings';
import { AssistantPicker } from './assistants';
import { meetsSendShortcut } from '../shortcuts.js';
import { usePreferences } from './preferences-store';
import { Sidebar } from './sidebar';
import { FileApproval } from './workspace';
import { Panel } from './panel';
import { AppPermissionDialog } from './app-permission';

const labels = {
  zh: {
    newChat: '新对话', workspace: '工作区', plugins: '插件', settings: '设置', configure: '设置模型',
    setup: '先在设置中连接模型，即可开始对话。', help: '把想做的事告诉我，我们一起慢慢完成。',
    greetings: ['夜深了，事情做不完也可以明天继续', '早上好，新的一天，从一件小事开始',
      '中午好，接下来的事我们一起理一理', '下午好，今天想一起做点什么？', '晚上好，今天过得怎么样？'],
    draft: '分配一个任务或提问任何问题', send: '发送消息', stop: '停止', stopping: '正在停止', stopped: '已停止',
    starting: '正在启动', reconnect: '重新连接会话', loading: '正在连接会话…', failed: '操作未完成，请检查运行状态。',
    drawing: '打开画布', newDrawing: '新建 Draw.io 画布', diagrams: '对话中的图表', diagram: '图表',
    discard: '当前图表有未保存的更改，确定放弃吗？',
    unknown: '无法确认这次执行的结果，请勿重复发送。可新建对话继续。', blocked: '本轮请求已被阻止。请调整问题后继续。',
    failure: {
      connection: '无法连接模型服务，请检查网络和服务地址。', auth: '认证未通过，请在设置中检查密钥或访问权限。',
      model: '模型不可用，请在设置中检查模型名称。', limit: '已达到请求限制，请稍后再试或缩短输入。',
      unknown: '本轮未完成，你可以继续提问。',
    },
  },
  en: {
    newChat: 'New chat', workspace: 'Workspace', plugins: 'Plugins', settings: 'Settings', configure: 'Set up model',
    setup: 'Connect a model in Settings to start chatting.', help: 'Tell me what you’d like to do and we can work through it together.',
    greetings: ['It’s late. We can pick this up tomorrow.', 'Good morning, let’s start with one small thing.',
      'Hello, let’s sort out what comes next.', 'Good afternoon, what shall we work on?', 'Good evening, how was your day?'],
    draft: 'Assign a task or ask a question', send: 'Send message', stop: 'Stop', stopping: 'Stopping', stopped: 'Stopped',
    starting: 'Starting', reconnect: 'Reconnect to chat', loading: 'Connecting…', failed: 'Action incomplete. Check the runtime status.',
    drawing: 'Open diagram', newDrawing: 'New Draw.io diagram', diagrams: 'Diagrams in this chat', diagram: 'Diagram',
    discard: 'Discard unsaved changes to the drawing?',
    unknown: 'The outcome is unknown. Avoid resending this request. Start a new chat to continue.',
    blocked: 'This request was blocked. Edit your question to continue.',
    failure: {
      connection: 'Cannot reach the model. Check your connection and service URL.',
      auth: 'Authentication failed. Check your API key or permissions in Settings.',
      model: 'Model unavailable. Check the model name in Settings.',
      limit: 'Request limit reached. Try again later or shorten your message.',
      unknown: 'This turn did not finish. You can continue chatting.',
    },
  },
};

function greetingIndex() {
  const hour = new Date().getHours();
  return hour < 5 || hour >= 23 ? 0 : hour < 11 ? 1 : hour < 14 ? 2 : hour < 18 ? 3 : 4;
}

export function Desktop() {
  const { shortcuts } = usePreferences();
  const api = window.harness;
  const t = labels[i18nService.getLanguage()];
  const [state, update] = useState<Snapshot>();
  const [model, setModel] = useState<ModelInfo>();
  const [settings, showSettings] = useState<false | 'general' | 'model' | 'computer'>(false);
  const [plugins, showPlugins] = useState(false);
  const [workspace, showWorkspace] = useState(false);
  const [canvas, draw] = useState<{ key: number; diagram?: Diagram }>();
  const [failed, fail] = useState(false);
  const [notice, setNotice] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [browserOwner, keepBrowser] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fileDrafts, setFileDrafts] = useState<Record<string, SelectedAttachment[]>>({});
  const [greeting] = useState(greetingIndex);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const dirty = useRef(false);
  const sequence = useRef(0);
  const pending = useRef(false);
  const configured = !!model?.model;
  const ready = configured && state?.status === Status.Ready && !waiting;

  useEffect(() => {
    const unsubscribe = api.subscribe(update);
    void api.modelInfo().then(info => {
      setModel(info);
      if (!info.model) showSettings('model');
    }).catch(() => fail(true));
    void api.state().then(first => update(current => current ?? first)).catch(() => fail(true));
    const beforeClose = (event: BeforeUnloadEvent) => {
      if (dirty.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', beforeClose);
    return () => {
      window.removeEventListener('beforeunload', beforeClose);
      unsubscribe();
    };
  }, [api]);

  useEffect(() => {
    if (state?.productName) document.title = state.productName;
  }, [state?.productName]);

  // Host reloads briefly report Starting with no identity. Keep the old panel
  // hidden until a real session arrives, regardless of which setting triggered it.
  const restarting = state?.status === Status.Starting && !state.sessionId;
  useLayoutEffect(() => {
    if (!restarting) keepBrowser(state?.sessionId ?? '');
  }, [restarting, state?.sessionId]);

  useLayoutEffect(() => {
    if (ready && !settings && !plugins && document.activeElement === document.body) {
      prompt.current?.focus({ preventScroll: true });
    }
  }, [settings, plugins, ready, state?.sessionId]);

  const draftId = state?.sessionId;
  const appendDraft = useCallback((text: string) => {
    if (!draftId) return;
    setDrafts(current => ({ ...current, [draftId]: [current[draftId], text].filter(Boolean).join('\n\n') }));
    prompt.current?.focus();
  }, [draftId]);

  if (!state || !model) return <div className="splash">
    {failed ? <button onClick={() => window.location.reload()}>{t.reconnect}</button> : t.loading}
  </div>;

  const { sessionId, sessions = [], runId, question, approval, messages, status } = state;
  const title = sessions.find(row => row.id === sessionId)?.title ||
    messages.find(row => row.role === 'user')?.text || t.newChat;
  const draft = drafts[sessionId] ?? '';
  const files = fileDrafts[sessionId] ?? [];
  const canSubmit = ready && (!!draft.trim() || files.length > 0);
  const busy = status === Status.Running || status === Status.Stopping;
  const locked = !configured || waiting || busy || status === Status.Starting;
  const error = !configured ? '' : status === Status.Unknown ? t.unknown : status === Status.Error ? t.failed :
    state.failure ? t.failure[state.failure] : state.outcome === 'blocked' ? t.blocked : '';
  const diagrams = model.drawEnabled ? messages.filter(row => row.role === 'tool' && !row.isError && row.diagramXml) : [];

  async function perform(action: () => Promise<void>, failure = t.failed) {
    if (pending.current) return;
    pending.current = true;
    setNotice('');
    setWaiting(true);
    try {
      await action();
    } catch {
      setNotice(failure);
    } finally {
      pending.current = false;
      setWaiting(false);
    }
  }

  function submit() {
    if (!canSubmit) return;
    void perform(async () => {
      await api.send(draft.trim(), sessionId, files.map(file => file.token));
      if (files.length) setFileDrafts(current => ({ ...current, [sessionId]: [] }));
      setDrafts(current => current[sessionId] === draft ? { ...current, [sessionId]: '' } : current);
    });
  }

  const canLeave = () => !dirty.current || window.confirm(t.discard);
  function closeDrawing() {
    dirty.current = false;
    draw(undefined);
  }
  function openDrawing(xml?: string, title?: string) {
    if (pending.current || !canLeave()) return;
    dirty.current = false;
    showPlugins(false);
    draw({ key: ++sequence.current, diagram: xml ? { xml, title: title?.trim() || t.diagram } : undefined });
  }
  function changeSession(action: () => Promise<void>) {
    if (pending.current || !canLeave()) return;
    closeDrawing();
    void perform(action);
  }

  function removeChats(ids: string[]) {
    if (locked || (ids.includes(sessionId) && !canLeave())) return;
    if (ids.includes(sessionId)) closeDrawing();
    void perform(async () => {
      // Keep the active identity valid until every other requested chat is removed.
      const order = ids.filter(id => id !== sessionId);
      if (ids.includes(sessionId)) order.push(sessionId);
      for (const id of order) {
        await api.manage(sessionId, id, { type: 'delete' });
        setDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
        if (fileDrafts[id]?.length) {
          setFileDrafts(current => ({ ...current, [id]: [] }));
          await Promise.all(fileDrafts[id].map(file => api.detach(file.token)));
        }
      }
    });
  }

  return <div className="desktop">
    <AppPermissionDialog />
    <Sidebar sessionId={sessionId} sessions={sessions} locked={locked} busy={busy}
      folder={model.workspace} onDelete={removeChats}
      rail={{
        state, canSchedule: ready && !settings && !plugins && !canvas && !draft && !files.length,
        onWorkspace: () => { if (canLeave()) { closeDrawing(); showPlugins(false); showWorkspace(true); } },
        onDraw: model.drawEnabled ? () => openDrawing() : undefined,
        onRun: async (text, id) => {
          if (id !== sessionId || !ready || pending.current || settings || plugins || canvas ||
              draft || files.length || document.querySelector('dialog[open], #cancel-dictation:not([data-phase=error])')) return false;
          let sent = false;
          await perform(async () => { await api.send(text, id); sent = true; });
          if (!sent) throw new Error('Schedule submission unconfirmed');
          return true;
        },
      }}
      hasDraft={id => !!drafts[id]?.trim() || !!fileDrafts[id]?.length}
      deleted={state.deletedSessions ?? []}
      onManage={(targetId, action) => {
        if (action.type === 'delete') return removeChats([targetId]);
        if (locked) return;
        const manage = () => api.manage(sessionId, targetId, action);
        if (action.type === 'duplicate') changeSession(manage);
        else void perform(manage);
      }}
      plugins={plugins} minContent={canvas ? 680 : workspace ? 635 : 320}
      onPlugins={visible => { if (plugins && waiting) return; showPlugins(visible); setNotice(''); }}
      onSettings={() => showSettings('general')}
      onNew={() => changeSession(() => api.newSession(sessionId))}
      onSelect={id => { if (id !== sessionId) changeSession(() => api.select(sessionId, id)); }} />
    {notice && <button className="notice" onClick={() => setNotice('')} role="status">{notice}</button>}
    {plugins && <Catalog model={model} state={state} waiting={waiting}
      onReturn={() => {
        showPlugins(false);
        requestAnimationFrame(() => document.querySelector<HTMLElement>(
          approval ? '#deny-once' : '#pending-question input:enabled',
        )?.focus());
      }}
      onToggle={key => {
        const disablingDraw = key === 'drawEnabled' && model.drawEnabled;
        if (disablingDraw && !canLeave()) return;
        void perform(async () => {
          const { model: id, baseURL, drawEnabled, askEnabled, browserEnabled } = model;
          const next = await api.configure({ id: model.activeId, model: id, baseURL, drawEnabled, askEnabled, browserEnabled, [key]: !model[key] });
          if (disablingDraw) closeDrawing();
          setModel(next);
        });
      }} onDraw={() => openDrawing()} onComputer={() => showSettings('computer')} onSettings={() => showSettings('model')} />}
    <main className="workbench" hidden={plugins}>
      <section className="room" data-home={!messages.length}>
        <header>
          {(messages.length > 0 || title !== t.newChat) && <strong title={title}>{title}</strong>}
          {messages.length > 0 && model.workspace && <span id="workspace-badge" title={model.workspace}>
            <FolderIcon /><bdi dir="ltr">{model.workspace.split(/[\\/]/).filter(Boolean).at(-1) || model.workspace}</bdi>
          </span>}
          {messages.length > 0 && <div id="chat-actions" />}
          {messages.length > 0 && model.drawEnabled && !canvas && <button id="draw-new" title={t.newDrawing} aria-label={t.newDrawing}
            onClick={() => openDrawing()}><ShareIcon /><span>Draw.io</span></button>}
          {!canvas && <button data-testid="toggle-workspace" aria-expanded={!!workspace} aria-label={t.workspace}
            title={t.workspace} onClick={() => showWorkspace(!workspace)}>
            {!messages.length ? <NewPanelIcon /> : <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="2" y="2.5" width="16" height="15" rx="2.5" /><path d="M12 3v14" />
            </svg>}
          </button>}
        </header>
        <div className="thread" data-empty={!messages.length}>
          {!messages.length ? <div className="welcome">
            <img src={logo} alt={state.productName} />
            <h2>{t.greetings[greeting]}</h2>
            <p>{configured ? t.help : t.setup}</p>
          </div> : <div className="messages"><Conversation key={sessionId} state={state} onQuote={appendDraft} /></div>}
          <ComposerColumn home={!messages.length}>
            {!!diagrams.length && <div className="diagrams" aria-label={t.diagrams}>
              {diagrams.map(({ id, diagramXml, text }, index) => <button key={id} data-diagram-id={id}
                title={text} onClick={() => openDrawing(diagramXml, text)}>
                <ShareIcon />{t.drawing}{diagrams.length > 1 && ' ' + (index + 1)}<ArrowUpRightIcon />
              </button>)}
            </div>}
            {approval && runId && <FileApproval key={approval.id} approval={approval} workspace={model.workspace}
              disabled={waiting || status !== Status.Running}
              onDecide={allow => void perform(() => api.approve(runId, approval.id, allow))} />}
            {question && runId && <div hidden={!!approval}>
              <Questions key={question.id} batch={question} runId={runId} />
            </div>}
            {error && <p role="alert">{error}</p>}
            <div className="composer-context">
              <AssistantPicker model={model} disabled={locked || !!canvas} choose={target => {
                if (!model.activeId || locked || canvas) return;
                const id = model.activeId;
                void perform(async () => setModel(await api.configure({ type: 'assistant', action: 'select', id, target })));
              }} />
              {!messages.length && <ProjectPicker path={model.workspace} disabled={locked || !!canvas}
                open={!!workspace && !canvas} toggle={() => showWorkspace(!workspace)} />}
            </div>
            <div className="input-box">
              {files.length > 0 && <AttachmentList files={files} disabled={waiting}
                remove={token => void perform(async () => {
                  await api.detach(token);
                  setFileDrafts(current => ({ ...current, [sessionId]: files.filter(file => file.token !== token) }));
                })} />}
              <textarea key={sessionId} id="prompt" ref={prompt} rows={messages.length ? 2 : 1} value={draft} disabled={!ready}
                placeholder={t.draft} aria-label={t.draft} onChange={event => {
                  const text = event.target.value;
                  setDrafts(current => ({ ...current, [sessionId]: text }));
                }} onKeyDown={event => {
                  if (!meetsSendShortcut(event, shortcuts) || event.defaultPrevented ||
                    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  event.preventDefault();
                  if (!event.repeat) submit();
                }} />
              <div className="controls">
                <AttachButton count={files.length} disabled={!ready} onClick={() => void perform(async () => {
                  const added = await api.attach(sessionId);
                  if (added.length) setFileDrafts(current => ({ ...current, [sessionId]: [...files, ...added] }));
                }, attachmentError())} />
                {!messages.length && model.drawEnabled && !canvas && <button id="draw-new" title={t.newDrawing}
                  aria-label={t.newDrawing} onClick={() => openDrawing()}><ShareIcon /></button>}
                {ready && !plugins && !settings && !canvas && <Dictation key={sessionId} append={appendDraft} />}
                <button id="open-settings" title={t.settings} onClick={() => showSettings('model')} data-configured={configured}>
                  <span>{model.model || t.configure}</span><ChevronDownIcon />
                </button>
                {status === Status.Starting && <span>{t.starting}</span>}
                {state.outcome === 'aborted' && <span>{t.stopped}</span>}
                {status === Status.Stopping && <span>{t.stopping}</span>}
                {busy ? <span id="stop">
                  <button title={t.stop} aria-label={t.stop} disabled={!runId || waiting || status === Status.Stopping}
                    onClick={() => runId && void perform(() => api.stop(runId))}><i /></button>
                </span> : <span id="send">
                  <button title={t.send} aria-label={t.send} disabled={!canSubmit} onClick={submit}>
                    <ArrowUpIcon />
                  </button>
                </span>}
              </div>
            </div>
          </ComposerColumn>
        </div>
      </section>
      <Panel key={restarting ? browserOwner : sessionId} state={state} model={model} locked={locked}
        visible={!plugins && !canvas && !settings && !restarting} hidden={!workspace || !!canvas || restarting} onReveal={() => showWorkspace(true)}
        onDraw={() => openDrawing()} onPlugins={() => showPlugins(true)}
        onDraft={value => {
          setDrafts(current => ({ ...current, [sessionId]: (current[sessionId] ? current[sessionId] + '\n' : '') + value }));
          requestAnimationFrame(() => prompt.current?.focus());
        }}
        onWorkspace={enabled => {
          if (locked || pending.current || !canLeave()) return;
          void perform(async () => {
            const next = await api.workspace(enabled);
            if (next.workspace !== model.workspace) closeDrawing();
            setModel(next);
          });
        }} />
      {canvas && <aside className="workspace" data-testid="right-workspace" data-drawing="true" aria-label={t.workspace}>
        <DrawioCanvas key={canvas.key} diagram={canvas.diagram}
          onDirtyChange={value => { dirty.current = value; }} onClose={closeDrawing} />
      </aside>}
    </main>
    {settings && <Settings initial={settings} model={model} state={state} plugins={plugins}
      onWorktree={async request => {
        if (pending.current || !canLeave()) return;
        const next = await api.worktrees.apply(request);
        if (next.workspace === model.workspace) return;
        closeDrawing();
        setModel(next);
        showSettings(false);
        showPlugins(false);
      }}
      onPlugins={() => { showSettings(false); showPlugins(true); }}
      busy={busy || waiting || status === Status.Starting} onClose={() => showSettings(false)}
      onSave={async input => {
        const keepSession = 'type' in input && (
          (input.type === 'remove' && input.id !== model.activeId) ||
          (input.type === 'assistant' && input.action !== 'select' &&
            !(input.action === 'archive' && input.target === model.assistantId))
        );
        if (!keepSession && !canLeave()) return;
        const next = await api.configure(input);
        if (!keepSession) closeDrawing();
        setModel(next);
        showSettings(false);
        showPlugins(false);
      }} />}
  </div>;
}
