import './application-settings.css';

import { ArrowPathIcon, ChartPieIcon, ClipboardDocumentIcon, FolderIcon, FolderOpenIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import logo from '../../../../../resources/icons/logo.png';
import type { ApplicationInfo, StorageSummary } from '@shared/app/application-settings.js';
import { Status } from '@shared/protocol.js';
import { i18nService } from '@/services/i18n';
import { SessionDialog } from '@/features/cowork/components/sessions/session-dialog';
import type { SessionExportFormat } from '@shared/cowork/session-export.js';

interface Props { state: Snapshot }

const labels = {
  zh: {
    partial: '部分文件未能统计，所示容量可能偏低。', unavailable: '暂时无法读取本机信息，请重试。',
    space: '磁盘占用', total: '应用数据总量', harness: 'Harness 运行数据', desktop: '桌面界面数据', browser: '浏览器数据', other: '其他文件',
    history: '会话历史', current: '当前分区', sessions: '会话文件', details: '存储明细', size: '会话与附件',
    refresh: '刷新', scan: '重新扫描', loading: '正在统计…', copyPath: '复制路径', copiedPath: '已复制路径。',
    attachmentBytes: '图片与附件文件', scope: '对话按服务地址、模型、密钥、助手和工作目录分开存放。',
    noProfile: '连接模型后可查看当前分区。', directory: '数据目录', open: '打开目录', openingFailed: '无法打开数据目录。',
    manage: '管理对话', active: '对话', untitled: '新对话',
    export: '导出对话', exported: '已导出对话。', empty: '当前分区还没有已保存的对话。',
    failure: '未能完成操作，请重试。', about: '关于', version: '版本', platform: '系统平台', copy: '复制版本信息',
    copied: '已复制', guide: '使用帮助', model: '如何连接模型？', chats: '为什么找不到先前的对话？',
    assistants: '切换或归档助手后会发生什么？', sharing: '哪些数据会发送给服务？',
    connect: '在模型设置中填写兼容 Chat Completions 的服务地址、模型 ID 和所需的密钥，保存后即可开始对话。',
    switchAssistant: '本机的助手库可供所有模型配置使用，每份配置会单独记住所选助手。切换助手后会打开对应分区的上次对话，首次使用时显示空白对话。归档当前助手后会切回默认助手。恢复档案后可重新选择该助手查看历史。',
    find: '请切回原来的模型配置、助手和工作目录，再从会话列表中查找。',
    sent: '发送消息时，当前助手的角色指令、相关上下文和附件会交给当前模型。工作目录工具读取的内容和命令输出也可能发送给模型。请只选择可共享的内容。',
  },
  en: {
    partial: 'Some files were skipped. The sizes shown may be incomplete.', unavailable: 'Local information is unavailable. Try again.',
    space: 'Disk usage', total: 'All app data', harness: 'Harness data', desktop: 'Desktop UI data', browser: 'Browser data', other: 'Other files',
    history: 'Conversation history', current: 'Current profile', sessions: 'Session files', details: 'Storage details', size: 'Sessions and attachments',
    refresh: 'Refresh', scan: 'Rescan', loading: 'Calculating…', copyPath: 'Copy path', copiedPath: 'Path copied.',
    attachmentBytes: 'Image and attachment files', scope: 'The service URL, model, key, assistant and working folder determine the conversation profile.',
    noProfile: 'Connect a model to view this profile.', directory: 'Data directory', open: 'Open folder', openingFailed: 'Cannot open the data directory.',
    manage: 'Manage conversations', active: 'Chats', untitled: 'New chat',
    export: 'Export conversation', exported: 'Conversation exported.', empty: 'No saved conversations in this profile.',
    failure: 'Could not complete this action. Try again.', about: 'About', version: 'Version', platform: 'Platform', copy: 'Copy version info',
    copied: 'Copied', guide: 'Help', model: 'How do I connect a model?', chats: 'Where are my previous conversations?',
    assistants: 'What happens when I switch or archive an assistant?', sharing: 'What data goes to a service?',
    connect: 'In model settings, enter the Chat Completions service URL, model ID and any required key. Save to start a conversation.',
    switchAssistant: 'All model profiles share this device’s assistant library. Each profile remembers its own selection. Switching assistants opens the last conversation for that combination, or a blank chat the first time. Archiving the current assistant switches you to the default. Restore and select the assistant again to see its history.',
    find: 'Return to the same model profile, assistant and working folder, then look in the conversation list.',
    sent: 'Sending a message shares the selected assistant’s instructions, relevant context and attachments with the model. Workspace file contents and command output may also be sent. Only choose content you can share.',
  },
};

const words = () => labels[i18nService.getLanguage()];
const number = (n: number) => n.toLocaleString(i18nService.getLanguage());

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
  const [exportId, setExportId] = useState<string>();
  const exportButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, report] = useState('');
  const sessions = state.sessions ?? [];
  const selected = sessions.find(item => item.id === target) ?? sessions.find(item => item.id === state.sessionId) ?? sessions[0];
  const exportRow = sessions.find(item => item.id === exportId);
  const disabled = busy || !!state.runId || state.status !== Status.Ready;
  useEffect(() => { if (!exportRow || disabled) setExportId(undefined); }, [disabled, exportRow]);
  function dismissExport() {
    setExportId(undefined);
    requestAnimationFrame(() => exportButton.current?.focus({ preventScroll: true }));
  }
  async function exportConversation(id: string, format: SessionExportFormat) {
    setExportId(undefined);
    if (disabled) return;
    setBusy(true);
    report('');
    try {
      if (await window.harness.exportSession(state.sessionId, id, format)) report(t.exported);
    } catch { report(t.failure); }
    finally {
      setBusy(false);
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) exportButton.current?.focus({ preventScroll: true });
      });
    }
  }
  return <section className="storage-card storage-management" aria-labelledby="storage-management-title">
    <header><h2 id="storage-management-title">{t.manage}</h2></header>
    {selected ? <div className="storage-export-row">
      <label htmlFor="storage-conversations">{t.active} · {number(sessions.length)}</label>
      <select id="storage-conversations" value={selected.id} disabled={busy}
        onChange={event => { select(event.target.value); report(''); }}>
        {sessions.map(row => <option key={row.id} value={row.id}>{row.title || t.untitled}</option>)}
      </select>
      <button id="storage-export" ref={exportButton} type="button" disabled={disabled} onClick={() => setExportId(selected.id)}>{t.export}</button>
    </div> : <p className="storage-empty">{t.empty}</p>}
    {feedback && <p className="storage-feedback" role={feedback === t.exported ? 'status' : 'alert'}
      id={feedback === t.exported ? 'storage-exported' : undefined}>{feedback}</p>}
    {exportRow && !disabled && createPortal(
      <SessionDialog key={exportRow.id} kind="export" row={exportRow} sessionId={state.sessionId}
        onDismiss={dismissExport} onExport={format => void exportConversation(exportRow.id, format)} />,
      document.body)}
  </section>;
}

export function StorageSettings({ state }: Props) {
  const t = words();
  const info = useInfo();
  const [revision, update] = useState(0);
  const [scan, setScan] = useState<{ sessionId: string; sizes?: StorageSummary; loading: boolean; failed?: boolean }>();
  const [pathStatus, setPathStatus] = useState('');
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    let current = true;
    const sessionId = state.sessionId;
    setScan(before => ({ sessionId, loading: true, sizes: before?.sessionId === sessionId ? before.sizes : undefined }));
    void window.harness.application.storage().catch(() => null).then(result => {
      if (current) setScan(before => ({ sessionId, loading: false,
        sizes: result ?? before?.sizes, failed: !result }));
    });
    return () => { current = false; };
  }, [revision, state.sessionId]);
  const sizes = scan?.sessionId === state.sessionId ? scan.sizes : undefined;
  const loading = scan?.sessionId !== state.sessionId || scan.loading;
  const refresh = () => update(value => value + 1);
  const categories = sizes ? [
    { name: t.harness, value: sizes.harness, color: 'var(--primary)' },
    { name: t.desktop, value: sizes.desktop, color: '#22c55e' },
    { name: t.browser, value: sizes.browser, color: '#f59e0b' },
    { name: t.other, value: sizes.total - sizes.harness - sizes.desktop - sizes.browser, color: '#94a3b8' },
  ] : [];
  const profile = sizes?.sessions !== undefined && sizes.attachments !== undefined
    ? { sessions: sizes.sessions, attachments: sizes.attachments } : undefined;
  async function openDirectory() {
    setOpening(true);
    setPathStatus('');
    setPathStatus(await window.harness.application.openDirectory().catch(() => false) ? '' : t.openingFailed);
    setOpening(false);
  }
  const lastScan = sizes ? new Date(sizes.scannedAt) : undefined;
  return <div id="storage-page">
    <section className="storage-card" aria-label={t.directory}>
      <div className="storage-path-row">
        <label htmlFor="application-directory"><FolderIcon aria-hidden="true" />{t.directory}</label>
        <div className="storage-path">
          <input readOnly id="application-directory" dir="ltr" value={info?.directory ?? ''}
            placeholder={info === null ? t.unavailable : t.loading} title={info?.directory} />
          <button id="storage-copy" type="button" aria-label={t.copyPath} title={t.copyPath} disabled={!info}
            onClick={() => { if (info) void navigator.clipboard.writeText(info.directory)
              .then(() => setPathStatus(t.copiedPath), () => setPathStatus(t.failure)); }}>
            <ClipboardDocumentIcon aria-hidden="true" />
          </button>
          <button id="storage-open" type="button" aria-label={t.open} title={t.open} disabled={!info || opening} onClick={() => void openDirectory()}>
            <FolderOpenIcon aria-hidden="true" />
          </button>
        </div>
        {pathStatus && <p className="storage-feedback" role={pathStatus === t.copiedPath ? 'status' : 'alert'}>{pathStatus}</p>}
      </div>
      <div className="storage-disk">
        <header className="storage-heading">
          <h2><span className="storage-disk-icon"><ChartPieIcon aria-hidden="true" /></span>{t.space}</h2>
          <button id="storage-refresh" type="button" disabled={loading} onClick={refresh}>
            <ArrowPathIcon aria-hidden="true" />{t.scan}
          </button>
        </header>
        {sizes ? <>
          <div className="storage-disk-total">
            <div><p>{t.total}</p><strong id="storage-size" data-bytes={sizes.total}>{bytes(sizes.total)}</strong></div>
            {lastScan && <time dateTime={lastScan.toISOString()} data-scanned-at={sizes.scannedAt}>{lastScan.toLocaleString(i18nService.getLanguage())}</time>}
          </div>
          <div className="storage-meter" aria-hidden="true">{categories.filter(row => row.value > 0).map(row =>
            <span key={row.name} style={{ flex: row.value, background: row.color }} />)}</div>
          <dl className="storage-breakdown">{categories.map(row => <div key={row.name}>
            <dt><i style={{ background: row.color }} />{row.name}</dt><dd data-bytes={row.value}>{bytes(row.value)}</dd>
          </div>)}</dl>
          {sizes.partial && <p role="status">{t.partial}</p>}
          {scan?.failed && <p role="alert">{t.unavailable}</p>}
        </> : <p role={loading ? 'status' : 'alert'}>{loading ? t.loading : t.unavailable}</p>}
      </div>
    </section>
    <section className="storage-history" aria-labelledby="storage-history-title">
      <header className="storage-heading">
        <div><h2 id="storage-history-title">{t.history}</h2><p>{t.scope}</p></div>
        <button id="storage-history-refresh" type="button" disabled={loading} onClick={refresh}>
          <ArrowPathIcon aria-hidden="true" />{t.refresh}
        </button>
      </header>
      {sizes && <div className="storage-card">
        <dl className="storage-history-summary">
          <div><dt>{t.harness}</dt><dd>{bytes(sizes.harness)}</dd></div>
          <div><dt>{t.active} · {t.current}</dt><dd>{number(state.sessions?.length ?? 0)}</dd></div>
          {profile && <div><dt>{t.size} · {t.current}</dt><dd>{bytes(profile.sessions + profile.attachments)}</dd></div>}
        </dl>
        {profile ? <details className="storage-history-details">
          <summary>{t.details}</summary>
          <dl><div><dt>{t.sessions}</dt><dd>{bytes(profile.sessions)}</dd></div>
            <div><dt>{t.attachmentBytes}</dt><dd>{bytes(profile.attachments)}</dd></div></dl>
        </details> : <p className="storage-empty">{t.noProfile}</p>}
      </div>}
    </section>
    <Conversations key={state.sessionId} state={state} />
  </div>;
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
