import { ipcRenderer } from 'electron';

import type { CanvasRequest, DrawioBridge } from '../../../plugins/extensions/drawio/contracts.js';
import { CanvasChannel } from '../../shared/plugins/app/drawio-channels.js';

let active: Parameters<DrawioBridge['watch']>[0] | undefined;

export const commit: DrawioBridge['commit'] = id => ipcRenderer.invoke(CanvasChannel.Commit, id);

export const watch: DrawioBridge['watch'] = listener => {
  active = listener;
  return () => { if (active === listener) active = undefined; };
};

// Reply immediately if no editor is mounted. The iframe has no IPC bridge.
ipcRenderer.on(CanvasChannel.Request, async (_event, request: CanvasRequest) => {
  const listener = active;
  let result = null;
  try {
    if (listener) result = await listener(request);
  } catch { /* A replaced or closed editor is unavailable. */ }
  await ipcRenderer.invoke(CanvasChannel.Reply, request.id, active === listener ? result : null).catch(() => {});
});
