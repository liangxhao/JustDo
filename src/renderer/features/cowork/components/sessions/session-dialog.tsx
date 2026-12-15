import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { PermissionMode, Status, type SessionDiagnostics, type SessionView } from '@shared/protocol.js';
import { SessionExportFormat } from '@shared/cowork/session-export.js';
import { i18nService } from '@/services/i18n';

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
    none: '未分组', unnamed: '新对话', loading: '正在读取会话记录…',
    failed: '无法读取此会话的记录。', copy: '复制摘要', copyId: '复制主会话 ID', copied: '已复制',
    copyFailed: '复制失败，请重试。', status: '状态', permission: '工具权限', refresh: '刷新',
    log: '导出诊断日志', logSaved: '诊断日志已导出', logFailed: '无法导出诊断日志。',
    logDescription: '诊断日志记录已保存的轮次、模型步骤和工具执行状态，不含消息正文、工具参数及输出。',
    created: '创建时间', stats: '会话统计', total: '消息总数', input: '用户消息', reply: '模型回复',
    tools: '工具调用', toolFailures: '本会话工具失败次数', model: '实际使用的模型', noModel: '无模型回复记录',
    usage: 'Token 用量', noUsage: '模型服务未报告用量', partialUsage: '有部分模型回复未报告用量。',
    uncached: '未缓存输入', output: '输出', cacheRead: '缓存读取', cacheWrite: '缓存写入', tokens: 'Token 总数',
    last: '最近记录的轮次', elapsed: '耗时', failure: '失败类型',
    waiting: { answer: '等待用户回答', approval: '等待用户审批' },
    failures: { connection: '连接或请求超时', auth: '认证失败', model: '模型请求无效',
      limit: '用量或上下文限制', unknown: '未知运行错误' },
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
    noFolder: 'No working directory', none: 'Ungrouped', unnamed: 'New chat', loading: 'Reading session records…',
    failed: 'Could not read records for this session.', copy: 'Copy diagnostics', copyId: 'Copy main session ID', copied: 'Copied',
    copyFailed: 'Could not copy. Try again.', status: 'Status', permission: 'Tool permissions', refresh: 'Refresh',
    log: 'Export diagnostic log', logSaved: 'Diagnostic log exported', logFailed: 'Could not export the diagnostic log.',
    logDescription: 'The log contains recorded turns, model steps and tool outcomes. It excludes message text, tool arguments and outputs.',
    created: 'Created', stats: 'Session statistics', total: 'Total messages', input: 'User messages', reply: 'Model replies',
    tools: 'Tool calls', toolFailures: 'Tool failures in this session', model: 'Models used', noModel: 'No model replies recorded',
    usage: 'Token usage', noUsage: 'No usage reported by the model provider', partialUsage: 'Some model replies did not report usage.',
    uncached: 'Uncached input', output: 'Output', cacheRead: 'Cache read', cacheWrite: 'Cache write', tokens: 'Total tokens',
    last: 'Last recorded turn', elapsed: 'Duration', failure: 'Failure type',
    waiting: { answer: 'Waiting for an answer', approval: 'Waiting for approval' },
    failures: { connection: 'Connection or request timeout', auth: 'Authentication failed', model: 'Invalid model request',
      limit: 'Usage or context limit', unknown: 'Unknown runtime error' },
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
}

function Facts({ rows, id }: { rows: Array<[string, string | number]>; id?: string }) {
  return <dl className="session-facts" id={id}>{rows.map(([name, value]) =>
    <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
  </dl>;
}

export function SessionDialog({ kind, row, sessionId, folder, group, onDismiss, onExport }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<SessionExportFormat>(SessionExportFormat.Json);
  const [diagnostics, setDiagnostics] = useState<SessionDiagnostics | null>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: true }>();
  const language = i18nService.getLanguage();
  const t = labels[language];
  const formatDate = (timestamp: number) => new Date(timestamp).toLocaleString(language);
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (kind === 'export') return;
    let current = true;
    void window.harness.sessionDiagnostics(sessionId, row.id).then(
      summary => { if (current) setDiagnostics(summary); },
      () => { if (current) setDiagnostics(null); },
    );
    return () => { current = false; };
  }, [kind, sessionId, row.id, revision]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (kind === 'export') onExport(format);
    else onDismiss();
  }

  async function copy() {
    setPending(true);
    try {
      const copyText = kind === 'details' ? window.harness.copySessionId : window.harness.copySessionDiagnostics;
      await copyText(sessionId, row.id);
      setFeedback({ text: t.copied });
    } catch {
      setFeedback({ text: t.copyFailed, error: true });
    } finally {
      setPending(false);
    }
  }

  async function exportLog() {
    setPending(true);
    setFeedback(undefined);
    try {
      if (await window.harness.exportSessionDiagnostics(sessionId, row.id)) setFeedback({ text: t.logSaved });
    } catch {
      setFeedback({ text: t.logFailed, error: true });
    } finally {
      setPending(false);
    }
  }

  const inspecting = kind !== 'export';
  const last = diagnostics?.lastTurn;
  const usage = diagnostics?.usage;
  const runtime = diagnostics?.awaiting ? t.waiting[diagnostics.awaiting] : t.states[diagnostics?.status ?? 'inactive'];
  const count = (value: number) => value.toLocaleString(language);
  const duration = (millis: number) => (millis / 1000).toLocaleString(language, {
    style: 'unit', unit: 'second', maximumFractionDigits: 2,
  });
  return <dialog className="model-settings session-dialog" ref={dialog} onClose={onDismiss}
    id={`session-${kind}-dialog`} aria-labelledby="session-dialog-title">
    <form onSubmit={submit}>
      <h2 id="session-dialog-title">{t[kind]}</h2>
      <div className="session-dialog-content">
        {inspecting && <Facts rows={[[t.title, row.title || t.unnamed], [t.id, row.id],
          ...(kind === 'details' ? [
            ...(diagnostics ? [[t.created, formatDate(diagnostics.createdAt)] as [string, string]] : []),
            [t.updated, formatDate(diagnostics?.lastActiveAt ?? row.updatedAt)], [t.folder, diagnostics?.cwd || folder || t.noFolder], [t.group, group || t.none],
          ] as Array<[string, string]> : [])]} />}
        {inspecting && !diagnostics &&
          <p role={diagnostics === null ? 'alert' : 'status'}>{diagnostics === null ? t.failed : t.loading}</p>}
        {kind === 'details' && diagnostics && usage && <>
          <h3>{t.stats}</h3>
          <Facts id="session-detail-stats" rows={[
            [t.status, runtime], [t.model, diagnostics.models.join(', ') || t.noModel],
            [t.total, count(diagnostics.inputs + diagnostics.replies)], [t.input, count(diagnostics.inputs)],
            [t.reply, count(diagnostics.replies)], [t.tools, count(diagnostics.toolCalls)],
          ]} />
          <h3>{t.usage}</h3>
          {usage.reported ? <>
            <Facts id="session-detail-usage" rows={[
              [t.uncached, count(usage.input - usage.cacheRead - usage.cacheWrite)], [t.output, count(usage.output)],
              [t.cacheRead, count(usage.cacheRead)], [t.cacheWrite, count(usage.cacheWrite)], [t.tokens, count(usage.input + usage.output)],
            ]} />
            {usage.reported < usage.steps && <p>{t.partialUsage}</p>}
          </> : <p>{t.noUsage}</p>}
        </>}
        {kind === 'diagnostics' && diagnostics && <>
          <Facts id="session-diagnostics-summary" rows={[
            [t.status, runtime], [t.permission, t.modes[diagnostics.permissionMode]], [t.toolFailures, count(diagnostics.toolFailures)],
            [t.last, last ? `#${last.number} · ${t.results[last.result]} · ${formatDate(last.time)}` : t.noTurns],
            ...(last ? [[t.elapsed, duration(last.elapsedMs)] as [string, string]] : []),
            ...(last?.failure ? [[t.failure, t.failures[last.failure]] as [string, string]] : []),
          ]} />
          <p>{t.logDescription}</p>
        </>}
        {kind === 'export' && <fieldset className="session-export-formats">
          <legend>{t.format}</legend>
          {[SessionExportFormat.Json, SessionExportFormat.Html, SessionExportFormat.Markdown].map(value =>
            <label key={value}><input type="radio" name="session-export-format" checked={format === value} value={value}
              onChange={() => setFormat(value)} />{t.formats[value]}</label>)}
        </fieldset>}
      </div>
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
      <footer>
        {inspecting && (kind === 'details' || diagnostics) && <button type="button" disabled={pending}
          id="copy-session-inspection" onClick={() => void copy()}>{kind === 'details' ? t.copyId : t.copy}</button>}
        {kind === 'diagnostics' && <>
          <button type="button" disabled={pending || diagnostics === undefined} onClick={() => {
            setFeedback(undefined);
            setDiagnostics(undefined);
            setRevision(revision + 1);
          }}>{t.refresh}</button>
          <button type="button" disabled={pending || !diagnostics} id="export-session-log" onClick={() => void exportLog()}>{t.log}</button>
        </>}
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
