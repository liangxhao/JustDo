import './application-settings.css';

import { ArrowPathIcon, ClipboardDocumentIcon, FolderOpenIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import logo from '../../resources/icons/logo.png';
import type { ApplicationInfo, StorageSummary } from '../application-settings.js';
import { Phase, Status } from '../protocol.js';
import { i18nService } from './i18n';

interface Props { state: Snapshot }

const labels = {
  zh: {
    conversation: '当前对话', prompts: '用户消息', answers: '模型回复步骤', files: '附件', tools: '工具记录',
    tokens: 'Token 用量', input: '未缓存输入', output: '输出', read: '缓存读取', write: '缓存写入',
    coverage: '已报告用量的回复步骤', source: '统计当前对话已保存的模型回复。仅包含服务报告的用量，副本会包含继承的历史。',
    unknown: '模型服务暂未报告用量', pending: '本轮用量会在对话保存后更新。', complete: '已完成',
    noTools: '当前对话没有工具记录。', other: '其他工具', refresh: '刷新', loading: '正在统计…',
    partial: '部分文件未能统计，所示容量可能偏低。', unavailable: '暂时无法读取本机信息，请重试。',
    space: '本机存储', total: '应用数据总量', all: '全部对话分区', current: '当前分区', sessions: '会话文件',
    attachmentBytes: '图片与附件文件', scope: '对话按服务地址、模型、密钥、助手和工作目录分开存放。',
    noProfile: '连接模型后可查看当前分区。', directory: '数据目录', open: '打开目录', openingFailed: '无法打开数据目录。',
    privacy: '会话、附件和工具结果可能含有敏感内容。请勿在应用运行时移动或修改数据文件。',
    manage: '管理对话', active: '对话', deleted: '最近删除', empty: '暂无可恢复的对话。', untitled: '新对话',
    export: '导出 Markdown', exported: '已导出对话。', restore: '恢复', restored: '已恢复对话。',
    retained: '移到最近删除的对话仍占用存储空间。恢复会保留原有记录和分组。',
    failure: '未能完成操作，请重试。', about: '关于', version: '版本', platform: '系统平台', copy: '复制版本信息',
    copied: '已复制', guide: '使用帮助', model: '如何连接模型？', chats: '为什么找不到先前的对话？',
    assistants: '切换或归档助手后会发生什么？', sharing: '哪些数据会发送给服务？',
    connect: '在模型设置中填写兼容 Chat Completions 的服务地址、模型 ID 和所需的密钥，保存后即可开始对话。',
    switchAssistant: '本机的助手库可供所有模型配置使用，每份配置会单独记住所选助手。切换助手后会打开对应分区的上次对话，首次使用时显示空白对话。归档当前助手后会切回默认助手。恢复档案后可重新选择该助手查看历史。',
    find: '请切回原来的模型配置、助手和工作目录，再查找最近对话或会话存储中的最近删除。切换配置不会移动历史。',
    sent: '发送消息时，当前助手的角色指令、相关上下文和附件会交给当前模型。工作目录工具读取的内容和命令输出也可能发送给模型。请只选择可共享的内容。',
  },
  en: {
    conversation: 'Current conversation', prompts: 'User messages', answers: 'Model steps', files: 'Attachments', tools: 'Tool activity',
    tokens: 'Token usage', input: 'Uncached input', output: 'Output', read: 'Cache reads', write: 'Cache writes',
    coverage: 'Steps with usage reports', source: 'Includes reported counts on saved responses in this chat. Copies include inherited history.',
    unknown: 'The model service has not reported usage.', pending: 'This turn updates after the chat is saved.', complete: 'Completed',
    noTools: 'No tools in this conversation.', other: 'Other tools', refresh: 'Refresh', loading: 'Calculating…',
    partial: 'Some files were skipped. The sizes shown may be incomplete.', unavailable: 'Local information is unavailable. Try again.',
    space: 'Local storage', total: 'All app data', all: 'All conversation profiles', current: 'Current profile', sessions: 'Session files',
    attachmentBytes: 'Image and attachment files', scope: 'The service URL, model, key, assistant and working folder determine the conversation profile.',
    noProfile: 'Connect a model to view this profile.', directory: 'Data directory', open: 'Open folder', openingFailed: 'Cannot open the data directory.',
    privacy: 'Chats, attachments and tool results can contain sensitive information. Avoid moving or editing these files while the app is running.',
    manage: 'Manage conversations', active: 'Chats', deleted: 'Recently deleted', empty: 'No conversations to restore.', untitled: 'New chat',
    export: 'Export Markdown', exported: 'Conversation exported.', restore: 'Restore', restored: 'Conversation restored.',
    retained: 'Recently deleted chats still take up space. Restoring preserves their history and group.',
    failure: 'Could not complete this action. Try again.', about: 'About', version: 'Version', platform: 'Platform', copy: 'Copy version info',
    copied: 'Copied', guide: 'Help', model: 'How do I connect a model?', chats: 'Where are my previous conversations?',
    assistants: 'What happens when I switch or archive an assistant?', sharing: 'What data goes to a service?',
    connect: 'In model settings, enter the Chat Completions service URL, model ID and any required key. Save to start a conversation.',
    switchAssistant: 'All model profiles share this device’s assistant library. Each profile remembers its own selection. Switching assistants opens the last conversation for that combination, or a blank chat the first time. Archiving the current assistant switches you to the default. Restore and select the assistant again to see its history.',
    find: 'Return to the same model profile, assistant and working folder. Check recent conversations and Recently deleted in Storage. Switching profiles leaves history in place.',
    sent: 'Sending a message shares the selected assistant’s instructions, relevant context and attachments with the model. Workspace file contents and command output may also be sent. Only choose content you can share.',
  },
};

const words = () => labels[i18nService.getLanguage()];
const number = (n: number) => n.toLocaleString(i18nService.getLanguage());

export function UsageSettings({ state }: Props) {
  const t = words();
  const { messages, usage } = state;
  const tools = messages.filter(item => item.role === 'tool');
  const groups = new Map<string, { total: number; completed: number }>();
  for (const tool of tools) {
    const name = tool.toolName || t.other;
    const group = groups.get(name) ?? { total: 0, completed: 0 };
    group.total++;
    if (tool.phase === Phase.Completed) group.completed++;
    groups.set(name, group);
  }
  const total = usage && usage.reported ? usage.input + usage.output : 0;
  const segments = usage && total ? [
    [t.input, usage.input - usage.cacheRead - usage.cacheWrite, '#34b981'],
    [t.output, usage.output, '#a78bfa'], [t.read, usage.cacheRead, '#60a5fa'], [t.write, usage.cacheWrite, '#f5b64c'],
  ] as const : [];
  return <>
    <section className="settings-card">
      <h3>{t.conversation}</h3>
      <div className="app-metrics">
        <div>{t.prompts}<strong id="usage-prompts">{number(messages.filter(row => row.role === 'user').length)}</strong></div>
        <div>{t.answers}<strong>{usage ? number(usage.steps) : '—'}</strong></div>
        <div>{t.files}<strong>{number(messages.reduce((n, row) => n + (row.attachments?.length ?? 0), 0))}</strong></div>
        <div>{t.tools}<strong id="usage-tools">{number(tools.length)}</strong></div>
      </div>
    </section>
    <section className="settings-card">
      <div className="settings-row"><div><strong>{t.tokens}</strong><p>{t.source}</p></div>
        <strong id="usage-total" data-tokens={total || undefined}>{total ? number(total) : '—'}</strong>
      </div>
      {usage && total ? <>
        <div className="app-token-bar" aria-hidden>{segments.map(([name, value, color]) =>
          <span key={name} style={{ flex: value, background: color }} />)}</div>
        <div className="app-token-legend">{segments.map(([name, value, color]) =>
          <span key={name}><i style={{ background: color }} />{name}<b>{number(value)}</b></span>)}</div>
        <p>{t.coverage} {number(usage.reported)} / {number(usage.steps)}</p>
      </> : <p id="usage-unreported">{t.unknown}</p>}
      {state.runId && <p>{t.pending}</p>}
    </section>
    <section className="settings-card">
      <h3>{t.tools}</h3>
      {!groups.size && <p>{t.noTools}</p>}
      {[...groups].sort((a, b) => b[1].total - a[1].total).map(([name, count]) =>
        <div className="settings-row" key={name}><div><strong>{name}</strong></div>
          <span>{t.complete} {number(count.completed)} / {number(count.total)}</span></div>)}
    </section>
  </>;
}

function useInfo() {
  const [info, setInfo] = useState<ApplicationInfo | null>();
  useEffect(() => {
    let current = true;
    void window.harness.application.info().catch(() => null).then(result => { if (current) setInfo(result); });
    return () => { current = false; };
  }, []);
  return info;
}

function bytes(value: number) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, value)) / 10));
  return (value / 1024 ** unit).toFixed(unit ? 2 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit];
}

function Conversations({ state }: Props) {
  const t = words();
  const [target, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, report] = useState('');
  const deleted = state.deletedSessions ?? [];
  const sessions = state.sessions ?? [];
  const selected = sessions.find(item => item.id === target) ?? sessions.find(item => item.id === state.sessionId);
  const disabled = busy || !!state.runId || state.status !== Status.Ready;
  async function act(id: string, restore: boolean) {
    setBusy(true);
    report('');
    try {
      if (restore) {
        await window.harness.manage(state.sessionId, id, { type: 'restore' });
        report(t.restored);
      } else if (await window.harness.exportSession(state.sessionId, id)) report(t.exported);
    } catch { report(t.failure); }
    finally { setBusy(false); }
  }
  return <section className="settings-card">
    <h3>{t.manage}</h3>
    <div className="settings-row"><div><strong>{t.active} · {number(sessions.length)}</strong></div>
      <button id="storage-export" disabled={disabled || !selected} onClick={() => selected && act(selected.id, false)}>{t.export}</button>
    </div>
    {selected && <select id="storage-conversations" aria-label={t.active} value={selected.id}
      onChange={event => { select(event.target.value); report(''); }}>
      {sessions.map(row => <option key={row.id} value={row.id}>{row.title || t.untitled}</option>)}
    </select>}
    <details className="app-deleted">
      <summary>{t.deleted} · {number(deleted.length)}</summary>
      <p>{deleted.length ? t.retained : t.empty}</p>
      {deleted.map(item => <div key={item.id} className="settings-row">
        <div><strong>{item.title || t.untitled}</strong></div>
        <button disabled={disabled} onClick={() => act(item.id, true)}>{t.restore}</button>
      </div>)}
    </details>
    {feedback && <p role="status" id={feedback === t.exported ? 'storage-exported' : undefined}>{feedback}</p>}
  </section>;
}

export function StorageSettings({ state }: Props) {
  const t = words();
  const info = useInfo();
  const [revision, update] = useState(0);
  const [sizes, setSizes] = useState<StorageSummary | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setSizes(undefined);
    void window.harness.application.storage().catch(() => null).then(result => { if (current) setSizes(result); });
    return () => { current = false; };
  }, [revision, state.sessionId]);
  return <>
    <section className="settings-card">
      <div className="settings-row"><div><strong>{t.space}</strong><p>{t.scope}</p></div>
        <button id="storage-refresh" disabled={sizes === undefined} onClick={() => update(revision + 1)}>
          <ArrowPathIcon />{t.refresh}</button>
      </div>
      {sizes ? <>
        <div className="app-metrics">
          <div>{t.total}<strong id="storage-size" data-bytes={sizes.total}>{bytes(sizes.total)}</strong></div>
          <div>{t.all}<strong>{bytes(sizes.profiles)}</strong></div>
        </div>
        {sizes.sessions !== undefined && sizes.attachments !== undefined ?
          <div className="settings-row"><div><strong>{t.current}</strong>
            <p>{t.sessions} {bytes(sizes.sessions)} · {t.attachmentBytes} {bytes(sizes.attachments)}</p>
          </div></div> : <p>{t.noProfile}</p>}
        {sizes.partial && <p role="status">{t.partial}</p>}
      </> : <p>{sizes === null ? t.unavailable : t.loading}</p>}
    </section>
    <section className="settings-card">
      <div className="settings-row"><div><strong>{t.directory}</strong>
        <p id="application-directory">{info?.directory ?? (info === null ? t.unavailable : t.loading)}</p></div>
        <button id="storage-open" disabled={!info} onClick={async () =>
          setFailed(!await window.harness.application.openDirectory().catch(() => false))}><FolderOpenIcon />{t.open}</button>
      </div>
      <p>{t.privacy}</p>
      {failed && <p role="alert">{t.openingFailed}</p>}
    </section>
    <Conversations state={state} />
  </>;
}

export function HelpSettings({ state }: Props) {
  const t = words();
  const info = useInfo();
  const [feedback, report] = useState('');
  async function copy() {
    if (!info) return;
    try {
      await navigator.clipboard.writeText([state.productName + ' ' + info.version, info.platform, 'Electron ' + info.electron].join('\n'));
      report(t.copied);
    } catch { report(t.failure); }
  }
  return <>
    <section className="settings-card" aria-label={t.about}>
      <div className="settings-row">
        <div className="app-build"><img src={logo} alt="" /><strong>{state.productName}</strong>
          <p>{t.version} <span id="app-version">{info?.version ?? '—'}</span></p>
        </div>
        <button id="copy-build" disabled={!info} onClick={copy}><ClipboardDocumentIcon />{t.copy}</button>
      </div>
      {info && <div className="settings-row"><div><strong>{t.platform}</strong></div>
        <span>{info.platform} · Electron {info.electron}</span></div>}
      {info === null && <p role="alert">{t.unavailable}</p>}
      {feedback && <p role="status">{feedback}</p>}
    </section>
    <section className="settings-card app-help">
      <h3>{t.guide}</h3>
      <details><summary>{t.model}</summary><p>{t.connect}</p></details>
      <details><summary>{t.assistants}</summary><p>{t.switchAssistant}</p></details>
      <details><summary>{t.chats}</summary><p>{t.find}</p></details>
      <details><summary>{t.sharing}</summary><p>{t.sent}</p></details>
    </section>
  </>;
}
