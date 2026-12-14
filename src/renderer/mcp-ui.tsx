import './mcp-ui.css';

import { ArrowPathIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { useLayoutEffect, useRef, useState } from 'react';

import type { McpUiState, McpUiTarget } from '../mcp-ui.js';
import { i18nService } from './i18n';
import { covered } from './native-viewport';

const labels = {
  zh: {
    reload: '重新加载应用', loading: '正在读取应用界面…', failed: '界面加载失败，请检查服务后重试。',
    scope: '来自 MCP 服务的界面，调用工具需确认。',
    resources: '加载同源资源', title: '允许本次加载这些资源吗？', allow: '允许本次加载', offline: '保持离线',
    prompt: '桌面端将从当前 MCP 服务获取以下文件。脚本可在沙箱中运行。界面会重新打开，未提交的输入将丢失。',
    partial: '部分资源未加载。', loaded: '已加载本次授权的资源。',
  },
  en: {
    reload: 'Reload app', loading: 'Loading app…', failed: 'Cannot load the app. Check the service and retry.',
    scope: 'This view comes from the MCP server. Tool calls require approval.',
    resources: 'Load same-origin files', title: 'Allow these assets once?', allow: 'Allow once', offline: 'Stay offline',
    prompt: 'The desktop will fetch these files from the current MCP server. Scripts may run in the sandbox. The view will reload and discard unsent input.',
    partial: 'Some assets did not load.', loaded: 'Approved assets loaded.',
  },
};

interface Props {
  target: McpUiTarget;
  active: boolean;
}

function Resource({ target: { sessionId, appId, tool, seq, file }, active }: Props) {
  const t = labels[i18nService.getLanguage()];
  const workspace = file?.workspace;
  const path = file?.path;
  const ref = useRef<HTMLDivElement>(null);
  const permission = useRef<HTMLDialogElement>(null);
  const [id, identify] = useState(() => crypto.randomUUID());
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [state, setState] = useState<McpUiState | null>(null);
  const api = window.harness.mcpUi;
  useLayoutEffect(() => {
    let current = true;
    const fail = () => { if (current) setStatus('failed'); };
    const remove = api.failed(key => { if (key === id) fail(); });
    setStatus('loading');
    setState(null);
    void api.open(id, { sessionId, appId, tool, seq, file: workspace && path ? { workspace, path } : undefined }).then(result => {
      if (!current) return;
      setState(result);
      setStatus(result ? 'ready' : 'failed');
    }, fail);
    return () => {
      current = false;
      remove();
      void api.close(id);
    };
  }, [api, id, sessionId, appId, tool, seq, workspace, path]);

  // A native child view is above the entire renderer. Hide it for modal
  // overlays, inactive tabs and collapsed panels without reloading the app.
  useLayoutEffect(() => {
    if (!active || status === 'failed') return;
    const box = ref.current!;
    let previous: string | undefined;
    function sync() {
      const rect = box.getBoundingClientRect();
      const { x, y, width, height } = rect;
      const theme = document.documentElement.classList.contains('dark') ? 'dark' as const : 'light' as const;
      const bounds = !covered(rect) && box.checkVisibility() && width && height ? { x, y, width, height, theme } : null;
      const key = JSON.stringify(bounds);
      if (key === previous) return;
      previous = key;
      void api.layout(id, bounds);
    }
    const size = new ResizeObserver(sync);
    size.observe(box);
    const overlay = new MutationObserver(sync);
    overlay.observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'aria-modal', 'hidden', 'data-workspace-picker-bounds'],
    });
    overlay.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('resize', sync);
    document.addEventListener('transitionend', sync);
    sync();
    return () => {
      size.disconnect();
      overlay.disconnect();
      window.removeEventListener('resize', sync);
      document.removeEventListener('transitionend', sync);
      void api.layout(id, null);
    };
  }, [active, api, id, status]);

  async function loadResources() {
    permission.current?.close();
    setStatus('loading');
    const result = await api.resources(id).catch(() => null);
    setState(result);
    setStatus(result ? 'ready' : 'failed');
  }

  return <section className="mcp-ui">
    <div className="mcp-ui-bar">
      <ShieldCheckIcon /><span>{t.scope}{state?.partial !== undefined &&
        ' ' + (state.partial ? t.partial : t.loaded)}</span>
      {status === 'ready' && !!state?.resources.length &&
        <button id="mcp-resources" onClick={() => permission.current?.showModal()}>{t.resources}</button>}
      <button id="mcp-ui-reload" title={t.reload} aria-label={t.reload} disabled={status === 'loading'}
        onClick={() => identify(crypto.randomUUID())}><ArrowPathIcon /></button>
    </div>
    <div id="mcp-ui-viewport" ref={ref} data-status={status}>
      {status !== 'ready' && <p role={status === 'failed' ? 'alert' : 'status'}>{t[status]}</p>}
    </div>
    <dialog ref={permission} id="mcp-resource-dialog" className="model-settings" aria-labelledby="mcp-resource-title">
      <h2 id="mcp-resource-title">{t.title}</h2>
      <p>{t.prompt}</p>
      <ul dir="ltr">{state?.resources.map((url, index) => <li key={index}>{url}</li>)}</ul>
      <footer>
        <button id="mcp-offline" autoFocus onClick={() => permission.current?.close()}>{t.offline}</button>
        <button className="primary-action" id="mcp-allow-resources" onClick={loadResources}>{t.allow}</button>
      </footer>
    </dialog>
  </section>;
}

export function McpUi(props: Props) {
  return <Resource key={JSON.stringify(props.target)} {...props} />;
}
