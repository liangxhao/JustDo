import { ipcRenderer } from 'electron';

import { Channel, type MainWindowState } from '../../shared/protocol.js';

export const windowControls: Window['harness']['windowControls'] = process.platform === 'win32' ? {
  state: () => ipcRenderer.invoke(Channel.WindowState),
  act: action => ipcRenderer.invoke(Channel.WindowAction, action),
  watch(listener) {
    const receive = (_event: Electron.IpcRendererEvent, state: MainWindowState) => listener(state);
    ipcRenderer.on(Channel.WindowUpdate, receive);
    return () => ipcRenderer.removeListener(Channel.WindowUpdate, receive);
  },
} : undefined;
