import { useEffect, useRef, useState } from 'react';
import type { AppPermission } from '@shared/protocol.js';
import { i18nService } from '@/services/i18n';

export function AppPermissionDialog() {
  const [action, setAction] = useState<AppPermission | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const zh = i18nService.getLanguage() === 'zh';
  useEffect(() => window.harness.watchPermission(setAction), []);
  useEffect(() => {
    if (action) dialog.current?.showModal();
    else dialog.current?.close();
  }, [action]);
  const decide = (allow: boolean) => {
    if (action) void window.harness.decideApp(action.id, allow);
  };
  return <dialog ref={dialog} className="model-settings" onCancel={() => decide(false)} aria-labelledby="app-title">
    {action && <>
      <h2 id="app-title">{zh ? '允许应用调用 MCP 工具吗？' : 'Allow this app to call an MCP tool?'}</h2>
      <p>{zh ? '以下参数将发送给服务，操作可能更改远程数据。' : 'Arguments will be sent to this service and may change remote data.'}</p>
      <div className="approval-preview" tabIndex={0} dir="ltr">
        <p>{action.server}</p><strong>{action.name}</strong><pre>{action.content}</pre>
      </div>
      <footer>
        <button autoFocus id="app-deny" onClick={() => decide(false)}>{zh ? '拒绝' : 'Deny'}</button>
        <button id="app-allow" className="primary-action" onClick={() => decide(true)}>{zh ? '允许本次' : 'Allow once'}</button>
      </footer>
    </>}
  </dialog>;
}
