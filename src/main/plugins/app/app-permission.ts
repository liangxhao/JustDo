import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';

import { Channel } from '../../../shared/protocol.js';

export function appPermission(win: BrowserWindow,
  listen: (channel: string, handler: (id: unknown, allow: unknown) => unknown) => void) {
  let pending: { id: string; finish(allow: boolean): void } | undefined;
  listen(Channel.AppDecision, (id, allow) => {
    if (pending && pending.id === id) pending.finish(allow === true);
  });
  win.on('closed', () => pending?.finish(false));
  return (server: string, name: string, args: Record<string, unknown>, signal: AbortSignal) => {
    const content = JSON.stringify(args, null, 2);
    if (pending || signal.aborted || content.length > 65536 || !name || name.length > 256 ||
        /[\p{Cc}\p{Cf}]/u.test(name)) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      const id = randomUUID();
      const abort = () => finish(false);
      const timer = setTimeout(abort, 120000);
      function finish(allowed: boolean) {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        pending = undefined;
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(Channel.AppPermission, null);
        resolve(allowed);
      }
      pending = { id, finish };
      signal.addEventListener('abort', abort, { once: true });
      win.webContents.send(Channel.AppPermission, { id, server, name, content });
    });
  };
}
