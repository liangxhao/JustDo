import { ChatBubbleLeftRightIcon, ComputerDesktopIcon, GlobeAltIcon, ShareIcon } from '@heroicons/react/24/outline';

import { Status, type ModelInfo } from '../protocol.js';
import { i18nService } from './i18n';
import { ExtensionManager } from './extensions';

const copy = {
  zh: {
    browser: '浏览器操作', web: '在右侧可见网页读取、导航、滚动、点击、填写、按键和选择下拉项。每次操作都需确认。',
    title: '插件', section: '系统内置', drawing: '新建图表，或让助手读取并修改当前画布。读取和替换需分别确认。',
    open: '新建画布', configure: '先连接模型以管理工具', interactive: '交互问答',
    active: '已注册', off: '已关闭', unavailable: '未注册', toggle: '启用', more: '其他已注册工具',
    answer: '正在等待你的回答，返回对话', approve: '有操作等待你确认，返回对话',
    busy: '执行结束后可调整插件。', env: '由启动环境管理', applying: '正在连接…',
    description: '需要补充信息时，助手可以在对话中提问。选择答案或补充文字后继续。',
  },
  en: {
    browser: 'Browser actions', web: 'Read, navigate, scroll, click, fill, press keys or select options on the visible page. Each action requires approval.',
    title: 'Plugins', section: 'Built in', drawing: 'Create diagrams or ask the assistant to edit the open canvas. Reading and replacing require separate approval.',
    open: 'New canvas', configure: 'Connect a model to manage tools', interactive: 'Interactive questions',
    active: 'Registered', off: 'Off', unavailable: 'Unregistered', toggle: 'Enable', more: 'Other registered tools',
    answer: 'Return to chat to answer', approve: 'Return to chat to review an action',
    busy: 'Wait for the current run to finish.', env: 'Managed by environment', applying: 'Connecting…',
    description: 'When the assistant needs details, choose an answer or add a note to continue in the chat.',
  },
};

export function Catalog({ model, state, waiting, onReturn, onToggle, onDraw, onComputer, onSettings }: {
  model: ModelInfo; state: Snapshot; waiting: boolean;
  onReturn(): void;
  onToggle(key: 'drawEnabled' | 'askEnabled' | 'browserEnabled'): void; onDraw(): void; onComputer(): void; onSettings(): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const applying = waiting || state.status === Status.Starting;
  const note = !model.model ? t.configure : applying ? t.applying : model.fromEnv ? t.env :
    state.runId ? t.busy : '';
  const cards = [
    { id: 'browser', key: 'browserEnabled', name: 'browser_snapshot', title: t.browser, text: t.web, Icon: GlobeAltIcon },
    { id: 'drawio', key: 'drawEnabled', name: 'create_diagram', title: 'Draw.io', text: t.drawing, Icon: ShareIcon },
    { id: 'ask-user-question', key: 'askEnabled', name: 'ask_user_question', title: t.interactive, text: t.description, Icon: ChatBubbleLeftRightIcon },
  ] as const;
  const browserTools = state.registeredTools?.filter(name => /^browser_(snapshot|navigate|click|fill|scroll|press|select)$/.test(name)) ?? [];
  const drawingTools = state.registeredTools?.filter(name => ['create_diagram', 'read_diagram', 'update_diagram'].includes(name)) ?? [];
  const extra = state.registeredTools?.filter(name => name !== 'computer' && !cards.some(card => card.name === name) && !browserTools.includes(name) && !drawingTools.includes(name));
  return <main className="catalog">
    <section>
      <h1>{t.title}</h1>
      <h2>{t.section}</h2>
      <div className="plugin-grid">
        {cards.map(({ id, key, name, title, text, Icon }) => {
          const tools = id === 'drawio' ? drawingTools : browserTools;
          const registered = state.registeredTools?.includes(name);
          const status = applying ? t.applying : registered ? t.active : model[key] ? t.unavailable : t.off;
          return <article key={id} data-plugin-id={id} data-registered={!!registered}>
            <span className="plugin-icon"><Icon /></span>
            <div><h3>{title} <small>{status}</small></h3><p>{text}</p>
              {(id === 'browser' || id === 'drawio') && registered ? <details>
                <summary><code>{name}</code> +{tools.length - 1}</summary>
                {tools.filter(tool => tool !== name).map(tool => <p key={tool}><code>{tool}</code></p>)}
              </details> : <p><code>{name}</code></p>}
            </div>
            <div className="plugin-actions">
              <label><input type="checkbox" role="switch" aria-label={title} disabled={!!note}
                checked={model[key]} onChange={() => onToggle(key)} />{t.toggle}</label>
              {key === 'drawEnabled' && model.drawEnabled &&
                <button id="draw-plugin" disabled={waiting} className="primary-action" onClick={onDraw}>{t.open}</button>}
            </div>
          </article>;
        })}
        <article data-plugin-id="computer" data-registered={!!state.registeredTools?.includes('computer')}>
          <span className="plugin-icon"><ComputerDesktopIcon /></span>
          <div><h3>{i18nService.getLanguage() === 'zh' ? '电脑操控' : 'Computer control'} <small>{
            applying ? t.applying : state.registeredTools?.includes('computer') ? t.active : t.off
          }</small></h3><p>{i18nService.getLanguage() === 'zh' ? '按次确认 Windows 窗口截图、键盘和鼠标操作。' :
            'Approve Windows screenshots, keyboard and pointer actions individually.'}</p><p><code>computer</code></p></div>
          <div className="plugin-actions"><button id="computer-settings" onClick={onComputer}>{i18nService.getLanguage() === 'zh' ? '设置' : 'Settings'}</button></div>
        </article>
      </div>
      {(state.approval || state.question) && state.runId ?
        <div className="plugin-note" role="status">
          <button className="primary-action" id={state.approval ? 'return-to-approval' : 'return-to-question'}
            onClick={onReturn}>{state.approval ? t.approve : t.answer}</button>
        </div> : note && <div className="plugin-note" role="status">{model.model ? note :
        <button onClick={onSettings}>{note}</button>}</div>}
      <ExtensionManager state={state} locked={applying || !!state.runId} />
      {!!extra?.length && <div className="plugin-note"><h2>{t.more}</h2>
        {extra.map(name => <p key={name}><code>{name}</code></p>)}</div>}
    </section>
  </main>;
}
