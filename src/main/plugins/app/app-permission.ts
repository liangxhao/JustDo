import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';

import { AppPermissionDecision, Channel } from '../../../shared/protocol.js';
import type { McpUiDocument, McpUiTarget } from '../../../shared/plugins/mcp-ui.js';

export interface AppToolGrant {
  view: Set<string>;
  key: string;
}

export function appToolGrant(doc: McpUiDocument, appId: McpUiTarget['appId'], name: string, view: Set<string>): AppToolGrant | undefined {
  const { lease, resourceUri, server, whileOpenTools } = doc;
  if (lease && resourceUri && whileOpenTools?.includes(name)) {
    return { view, key: JSON.stringify([lease, appId, server, resourceUri, name]) };
  }
}

export function appPermission(win: BrowserWindow,
  listen: (channel: string, handler: (id: unknown, decision: unknown) => unknown) => void) {
  let pending: { id: string; finish(decision: unknown): void } | undefined;
  listen(Channel.AppDecision, (id, decision) => {
    if (pending && pending.id === id) pending.finish(decision);
  });
  win.on('closed', () => pending?.finish(AppPermissionDecision.Deny));
  const open = () => !win.isDestroyed() && !win.webContents.isDestroyed();

  function prompt(server: string, name: string, content: string, signal: AbortSignal, allowWhileOpen: boolean) {
    return new Promise<AppPermissionDecision>(resolve => {
      const id = randomUUID();
      const abort = () => finish(AppPermissionDecision.Deny);
      const timer = setTimeout(abort, 120000);
      function finish(decision: unknown) {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        pending = undefined;
        if (open()) win.webContents.send(Channel.AppPermission, null);
        resolve(decision === AppPermissionDecision.Once || allowWhileOpen && decision === AppPermissionDecision.WhileOpen
          ? decision : AppPermissionDecision.Deny);
      }
      pending = { id, finish };
      signal.addEventListener('abort', abort, { once: true });
      win.webContents.send(Channel.AppPermission, { id, server, name, content, ...(allowWhileOpen && { allowWhileOpen: true }) });
    });
  }

  return async function <T>(server: string, name: string, args: Record<string, unknown>, signal: AbortSignal,
    execute: () => Promise<T>, grant?: AppToolGrant) {
    const content = JSON.stringify(args, null, 2);
    if (pending || !open() || signal.aborted || content.length > 65536 || !name || name.length > 256 ||
        /[\p{Cc}\p{Cf}]/u.test(name)) throw new Error('App call declined');
    const decision = grant?.view.has(grant.key) ? AppPermissionDecision.Once : await prompt(server, name, content, signal, !!grant);
    if (decision === AppPermissionDecision.Deny || signal.aborted) throw new Error('App call declined');
    const result = await execute();
    if (decision === AppPermissionDecision.WhileOpen && !signal.aborted) grant?.view.add(grant.key);
    return result;
  };
}
