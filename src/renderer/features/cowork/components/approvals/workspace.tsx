import './workspace.css';

import { CommandLineIcon, ComputerDesktopIcon, DocumentPlusIcon, PencilSquareIcon } from '@heroicons/react/24/outline';

import { DrawioIcon } from '../../../../../../plugins/extensions/drawio/icon';
import { i18nService } from '@/services/i18n';

const labels = {
  zh: {
    create: '允许写入这个文件吗？', content: '文件内容', empty: '空文件',
    edit: '允许修改这个文件吗？', before: '修改前', after: '修改后', replaceAll: '将替换文件中所有匹配的内容。',
    patch: '允许对工作目录应用此补丁吗？', patchContent: '补丁内容',
    command: '允许运行这条命令吗？', background: '允许在后台运行这条命令吗？', cwd: '运行目录', shell: '命令解释器',
    sandbox: '允许扩大这次操作的沙箱权限吗？', tool: '请求权限的工具',
    warning: '命令遵循「沙箱与隔离」中的执行方式。本机执行可修改工作目录外的文件。命令可以联网，输出会发送给模型。停止无法撤销已发生的操作。',
    params: '调用参数',
    computer: '允许本次电脑操作吗？', application: '允许助手访问该应用吗？', appAllow: '允许本会话',
    deviceWarning: '请核对下方操作。截图会保存到本机会话并发送给模型。键鼠动作可能提交数据，停止无法撤销。',
    drawio: '允许本次画布操作吗？', drawingWarning: '读取会将全部页面发送给模型并保存到会话。替换只更新当前画布，文件仍需手动保存。',
    browser: '允许助手操作当前网页吗？', webWarning: '网页内容可能发送给模型。点击、填写、按键或选择下拉项都可能提交数据，请核对网页和具体操作。',
    allow: '允许本次', deny: '拒绝',
  },
  en: {
    computer: 'Allow this computer action?', application: 'Allow access to this app?', appAllow: 'Allow for this session',
    deviceWarning: 'Check the requested action. Screenshots are stored locally and sent to the model. Input can submit data and cannot be undone by stopping.',
    drawio: 'Allow this diagram action?', drawingWarning: 'Reading sends all pages to the model and stores them in the conversation. Changes affect the canvas only. Save the file separately.',
    create: 'Allow this file to be written?', content: 'File contents', empty: 'Empty file',
    edit: 'Allow changes to this file?', before: 'Before', after: 'After', replaceAll: 'Replace every match in this file.',
    patch: 'Apply this patch in the working folder?', patchContent: 'Patch contents',
    command: 'Run this command?', background: 'Run this command in the background?', cwd: 'Working directory', shell: 'Interpreter',
    sandbox: 'Allow wider sandbox permissions for this operation?', tool: 'Tool requesting permission',
    warning: 'The command follows Sandbox & isolation settings. Local execution can change files outside the working folder. Commands can use the network and their output goes to the model. Stopping cannot undo changes.',
    params: 'Arguments',
    browser: 'Allow this browser action?', webWarning: 'Page content may be sent to the model. Clicking, filling, pressing a key or selecting an option may submit data. Check the page and action.',
    allow: 'Allow once', deny: 'Deny',
  },
};

export function FileApproval({ approval, workspace, disabled, onDecide }: {
  approval: NonNullable<Snapshot['approval']>;
  workspace?: string;
  disabled: boolean;
  onDecide(allow: boolean): void;
}) {
  const language = i18nService.getLanguage();
  const t = labels[language];
  const command = approval.kind === 'command';
  const sandbox = approval.kind === 'sandbox';
  const edit = approval.kind === 'edit';
  const patch = approval.kind === 'patch';
  const computer = approval.kind === 'computer';
  const application = computer && approval.scope === 'application';
  const drawing = approval.kind === 'drawio';
  const browser = approval.kind === 'browser';
  const requiresWorkspace = command || edit || patch || approval.kind === 'create';
  const canAllow = !disabled && (!requiresWorkspace || !!workspace) && (!edit || approval.before !== undefined);
  const Icon = drawing ? DrawioIcon : computer ? ComputerDesktopIcon :
    command || sandbox ? CommandLineIcon : edit || patch ? PencilSquareIcon : DocumentPlusIcon;
  return <section id="pending-approval" aria-labelledby="approval-label" onKeyDown={event => {
    if (disabled || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as Element;
    if (target.closest('input, textarea, select, [contenteditable=true]')) return;
    const allow = event.key === 'Enter' && canAllow && !target.closest('button');
    if (!allow && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onDecide(allow);
  }}>
    <h3 id="approval-label"><Icon />{application ? t.application : command && approval.background ? t.background : t[approval.kind]}</h3>
    <div className="approval-preview" key={approval.id} tabIndex={0}>
      {command && <p role="alert">{t.warning}</p>}
      {command && <span>{t.cwd}</span>}
      {browser && <p role="alert">{t.webWarning}</p>}
      {computer && !application && <p role="alert">{t.deviceWarning}</p>}
      {drawing && <p role="alert">{t.drawingWarning}</p>}
      {(requiresWorkspace || (sandbox && workspace)) && <div className="approval-folder" dir="ltr">{workspace}</div>}
      {sandbox && <span>{t.tool}</span>}
      <code id="approval-path" dir="ltr">{approval.path}</code>
      {edit && <>
        {approval.replaceAll && <p role="alert">{t.replaceAll}</p>}
        <span>{t.before}</span>
        <pre id="approval-before" tabIndex={0} dir="ltr" style={{ whiteSpace: 'pre-wrap' }}>{approval.before}</pre>
      </>}
      {!application && !sandbox && (browser || computer || drawing ? <span>{t.params}</span>
        : command ? <span>{t.shell} · {navigator.userAgent.includes('Windows') ? 'PowerShell' : 'Bash'}</span>
        : patch ? <span>{t.patchContent}</span>
        : <span>{edit && t.after + ' · '}{approval.content ? t.content : t.empty}</span>)}
      {application || sandbox ? <p id="approval-content">{language === 'zh' ? approval.contentZh ?? approval.content : approval.content}</p>
        : <pre id="approval-content" dir="ltr" tabIndex={0}>{approval.content}</pre>}
    </div>
    <footer>
      <button id="deny-once" type="button" disabled={disabled} aria-keyshortcuts="Escape" onClick={() => onDecide(false)}>{t.deny}</button>
      <button id="allow-once" type="button" disabled={!canAllow} aria-keyshortcuts="Enter"
        onClick={() => onDecide(true)}>{application ? t.appAllow : t.allow}</button>
    </footer>
  </section>;
}
