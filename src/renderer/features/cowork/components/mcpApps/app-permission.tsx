import { useEffect, useRef, useState } from 'react';
import { AppPermissionDecision, type AppPermission } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';

export function AppPermissionDialog() {
  const [action, setAction] = useState<AppPermission | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const zh = useLanguage() === 'zh';
  useEffect(() => window.harness.watchPermission(setAction), []);
  useEffect(() => {
    if (action) dialog.current?.showModal();
    else dialog.current?.close();
  }, [action]);
  const decide = (decision: AppPermissionDecision) => {
    if (action) void window.harness.decideApp(action.id, decision);
  };
  return <dialog ref={dialog} className="model-settings" onCancel={() => decide(AppPermissionDecision.Deny)} aria-labelledby="app-title">
    {action && <>
      <h2 id="app-title">{zh ? '允许应用调用 MCP 工具吗？' : 'Allow this app to call an MCP tool?'}</h2>
      <p>{zh ? '以下参数将发送给服务，操作可能更改远程数据。' : 'Arguments will be sent to this service and may change remote data.'}</p>
      <div className="approval-preview" tabIndex={0} dir="ltr">
        <p>{action.server}</p><strong>{action.name}</strong><pre>{action.content}</pre>
      </div>
      {action.allowWhileOpen && <p>{zh ? '授权仅适用于此应用窗口中的这个工具，关闭后失效。' :
        'This option applies to this tool in the current app view and expires when it closes.'}</p>}
      <footer>
        <button autoFocus id="app-deny" onClick={() => decide(AppPermissionDecision.Deny)}>{zh ? '拒绝' : 'Deny'}</button>
        {action.allowWhileOpen && <button id="app-allow-while-open" onClick={() => decide(AppPermissionDecision.WhileOpen)}>
          {zh ? '应用打开期间允许' : 'Allow while app is open'}
        </button>}
        <button id="app-allow" className="primary-action" onClick={() => decide(AppPermissionDecision.Once)}>{zh ? '允许本次' : 'Allow once'}</button>
      </footer>
    </>}
  </dialog>;
}
