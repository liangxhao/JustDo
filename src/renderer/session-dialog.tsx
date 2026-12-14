import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { PermissionMode, Status, type SessionDiagnostics, type SessionView } from '../protocol.js';
import { SessionExportFormat } from '../session-export.js';
import { i18nService } from './i18n';

type Row = NonNullable<SessionView['sessions']>[number];
export type SessionDialogKind = 'details' | 'diagnostics' | 'export';

const labels = {
  zh: {
    details: '会话详情', diagnostics: '诊断', export: '导出对话', save: '保存', cancel: '取消', close: '关闭',
    delete: '删除对话', deleteTitle: '确认删除对话', deleteMessage: '此操作无法撤销，对话的所有消息记录将被永久删除。',
    batchDelete: '删除', batchDeleteTitle: '确认批量删除', batchDeleteMessage: '确定要删除选中的 {count} 个对话吗？此操作不可撤销。',
    format: '导出格式', formats: {
      json: 'OpenAI 兼容 JSON', html: 'HTML 网页', markdown: 'Markdown',
    },
    title: '标题', id: '主会话 ID', updated: '最近活动', folder: '工作目录', group: '分组', noFolder: '未设置工作目录',
    none: '未分组', unnamed: '新对话', loading: '正在读取会话诊断…',
    failed: '无法读取这条会话的诊断。', copy: '复制诊断', copied: '已复制', status: '状态', permission: '工具权限',
    input: '用户消息', reply: '模型回复', tools: '工具调用', last: '最近记录的轮次',
    states: { [Status.Starting]: '启动中', [Status.Ready]: '空闲', [Status.Running]: '运行中', [Status.Stopping]: '正在停止',
      [Status.Unknown]: '状态待确认', [Status.Error]: '运行异常', inactive: '未打开' },
    modes: { [PermissionMode.ReadOnly]: '只读', [PermissionMode.Workspace]: '工作区', [PermissionMode.Full]: '完全权限' },
    results: { completed: '已完成', aborted: '已取消', blocked: '已阻止', error: '失败', 'max-tokens': '达到输出上限',
      interrupted: '已中断', forked: '已分叉' },
    noTurns: '暂无完整的轮次记录',
  },
  en: {
    details: 'Session details', diagnostics: 'Diagnostics', export: 'Export conversation', save: 'Save', cancel: 'Cancel', close: 'Close',
    delete: 'Delete conversation', deleteTitle: 'Confirm Deletion', deleteMessage: 'This action cannot be undone. All messages in this conversation will be permanently deleted.',
    batchDelete: 'Delete', batchDeleteTitle: 'Confirm Batch Deletion',
    batchDeleteMessage: 'Are you sure you want to delete {count} selected conversations? This action cannot be undone.',
    format: 'Export format', formats: { json: 'OpenAI-compatible JSON', html: 'HTML page', markdown: 'Markdown' },
    title: 'Title', id: 'Main session ID', updated: 'Last active', folder: 'Working directory', group: 'Group',
    noFolder: 'No working directory', none: 'Ungrouped', unnamed: 'New chat', loading: 'Reading session diagnostics…',
    failed: 'Could not read diagnostics for this session.', copy: 'Copy diagnostics', copied: 'Copied', status: 'Status',
    permission: 'Tool permissions', input: 'User messages', reply: 'Model replies', tools: 'Tool calls', last: 'Last recorded turn',
    states: { [Status.Starting]: 'Starting', [Status.Ready]: 'Idle', [Status.Running]: 'Running', [Status.Stopping]: 'Stopping',
      [Status.Unknown]: 'Unconfirmed', [Status.Error]: 'Runtime error', inactive: 'Not open' },
    modes: { [PermissionMode.ReadOnly]: 'Read-only', [PermissionMode.Workspace]: 'Workspace', [PermissionMode.Full]: 'Full access' },
    results: { completed: 'Completed', aborted: 'Cancelled', blocked: 'Blocked', error: 'Failed', 'max-tokens': 'Output limit reached',
      interrupted: 'Interrupted', forked: 'Forked' },
    noTurns: 'No complete turn recorded',
  },
};

interface Props {
  kind: SessionDialogKind;
  row: Row;
  sessionId: string;
  folder?: string;
  group?: string;
  onDismiss(): void;
  onExport(format: SessionExportFormat): void;
  onError(): void;
}

function Facts({ rows, id }: { rows: Array<[string, string | number]>; id?: string }) {
  return <dl className="session-facts" id={id}>{rows.map(([name, value]) =>
    <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
  </dl>;
}

export function SessionDialog({ kind, row, sessionId, folder, group, onDismiss, onExport, onError }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<SessionExportFormat>(SessionExportFormat.Json);
  const [diagnostics, setDiagnostics] = useState<SessionDiagnostics | null>();
  const [copied, setCopied] = useState(false);
  const language = i18nService.getLanguage();
  const t = labels[language];
  const formatDate = (timestamp: number) => new Date(timestamp).toLocaleString(language);
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (kind !== 'diagnostics') return;
    let current = true;
    void window.harness.sessionDiagnostics(sessionId, row.id).then(
      summary => { if (current) setDiagnostics(summary); },
      () => { if (current) setDiagnostics(null); },
    );
    return () => { current = false; };
  }, [kind, sessionId, row.id]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (kind === 'export') onExport(format);
    else onDismiss();
  }

  const summary: Array<[string, string | number]> = diagnostics ? [
    [t.status, t.states[diagnostics.status ?? 'inactive']], [t.permission, t.modes[diagnostics.permissionMode]],
    [t.input, diagnostics.inputs], [t.reply, diagnostics.replies], [t.tools, diagnostics.toolCalls],
    [t.last, diagnostics.lastTurn ? `#${diagnostics.lastTurn.number} · ${t.results[diagnostics.lastTurn.result]} · ${formatDate(diagnostics.lastTurn.time)}` : t.noTurns],
  ] : [];
  return <dialog className="model-settings session-dialog" ref={dialog} onClose={onDismiss}
    id={`session-${kind}-dialog`} aria-labelledby="session-dialog-title">
    <form onSubmit={submit}>
      <h2 id="session-dialog-title">{t[kind]}</h2>
      {(kind === 'details' || kind === 'diagnostics') && <Facts rows={[[t.title, row.title || t.unnamed], [t.id, row.id],
        ...(kind === 'details' ? [[t.updated, formatDate(row.updatedAt)], [t.folder, folder || t.noFolder],
          [t.group, group || t.none]] as Array<[string, string]> : [])]} />}
      {kind === 'diagnostics' && (diagnostics ? <Facts rows={summary} id="session-diagnostics-summary" /> :
        <p role={diagnostics === null ? 'alert' : 'status'}>{diagnostics === null ? t.failed : t.loading}</p>)}
      {kind === 'export' && <fieldset className="session-export-formats">
        <legend>{t.format}</legend>
        {[SessionExportFormat.Json, SessionExportFormat.Html, SessionExportFormat.Markdown].map(value =>
          <label key={value}><input type="radio" name="session-export-format" checked={format === value} value={value}
            onChange={() => setFormat(value)} />{t.formats[value]}</label>)}
      </fieldset>}
      <footer>
        {kind === 'diagnostics' && diagnostics && <button type="button" onClick={() => {
          const lines = [[t.id, row.id], ...summary].map(([name, value]) => `${name} · ${value}`);
          void navigator.clipboard.writeText(lines.join('\n')).then(() => setCopied(true), onError);
        }}>{copied ? t.copied : t.copy}</button>}
        {kind === 'export' && <button type="button" onClick={onDismiss}>{t.cancel}</button>}
        <button className="primary-action" type="submit">
          {kind === 'export' ? `${t.save} ${t.formats[format]}` : t.close}
        </button>
      </footer>
    </form>
  </dialog>;
}

export function SessionDeleteDialog({ count, onDismiss, onDelete }: { count?: number; onDismiss(): void; onDelete(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const language = i18nService.getLanguage();
  const t = labels[language];
  const batch = count !== undefined;
  const countLabel = count?.toLocaleString(language) ?? '';
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="model-settings session-delete-dialog" id={batch ? 'session-batch-delete-dialog' : 'session-delete-dialog'}
    aria-labelledby="session-delete-title" aria-describedby="session-delete-message" onClose={onDismiss}
    onPointerDown={event => { backdropPress.current = event.target === event.currentTarget; }}
    onClick={event => {
      if (backdropPress.current && event.target === event.currentTarget) onDismiss();
      backdropPress.current = false;
    }}>
    <form onSubmit={event => { event.preventDefault(); onDelete(); }}>
      <header>
        <span className="session-delete-warning"><ExclamationTriangleIcon aria-hidden="true" /></span>
        <h2 id="session-delete-title">{batch ? t.batchDeleteTitle : t.deleteTitle}</h2>
      </header>
      <p id="session-delete-message">{batch ? t.batchDeleteMessage.replace('{count}', countLabel) : t.deleteMessage}</p>
      <footer>
        <button type="button" onClick={onDismiss}>{t.cancel}</button>
        <button className="chat-delete" type="submit">{batch ? `${t.batchDelete} (${countLabel})` : t.delete}</button>
      </footer>
    </form>
  </dialog>;
}
