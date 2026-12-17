import { PermissionMode } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { permissionCopy } from '@/features/cowork/components/approvals/permission-copy';
import './sandbox-settings.css';

const copy = {
  zh: {
    title: '按会话隔离',
    description: '在消息输入框旁切换当前会话的访问模式。新会话使用通用设置中的会话默认权限。',
    defaultPermission: '查看会话默认权限',
    [PermissionMode.ReadOnly]: '限制文件修改。命令需要扩大沙箱权限时会请求批准。',
    [PermissionMode.Workspace]: '可以在工作区内修改文件。命令需要扩大沙箱权限时会请求批准。',
    [PermissionMode.Full]: '以当前账户权限访问文件和运行命令。',
  },
  en: {
    title: 'Isolation by session',
    description: 'Change the current access mode beside the message composer. New sessions use the default session permission in General settings.',
    defaultPermission: 'View default session permission',
    [PermissionMode.ReadOnly]: 'Restrict file changes. Commands request approval when they need wider sandbox permissions.',
    [PermissionMode.Workspace]: 'Allow file changes in the working folder. Commands request approval when they need wider sandbox permissions.',
    [PermissionMode.Full]: 'Access files and run commands with your system account permissions.',
  },
};

export function SandboxSettings({ onDefault }: { onDefault(): void }) {
  const lang = useLanguage();
  const t = copy[lang];
  const names = permissionCopy[lang];
  return <section id="sandbox-settings" aria-labelledby="sandbox-settings-heading">
    <h2 id="sandbox-settings-heading">{t.title}</h2>
    <p>{t.description}</p>
    <dl className="sandbox-permissions settings-card">
      {Object.values(PermissionMode).map(mode => <div key={mode} className="settings-row" data-sandbox-permission={mode}>
        <div><dt>{names[mode].name}</dt><dd>{t[mode]}</dd></div>
      </div>)}
    </dl>
    <button type="button" id="open-default-permission" onClick={onDefault}>{t.defaultPermission}</button>
  </section>;
}
