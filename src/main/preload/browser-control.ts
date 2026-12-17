import { ipcRenderer } from 'electron';

import { BrowserControlChannel, type BrowserControlBridge, type BrowserControlView } from '../../shared/browser-control/browser-control.js';

export const browserControl: BrowserControlBridge = {
  state: sessionId => ipcRenderer.invoke(BrowserControlChannel.State, sessionId),
  subscribe(listener) {
    const update = (_event: Electron.IpcRendererEvent, state: BrowserControlView) => listener(state);
    ipcRenderer.on(BrowserControlChannel.Update, update);
    return () => { ipcRenderer.removeListener(BrowserControlChannel.Update, update); };
  },
  setEmbeddedAllowed: allowed => ipcRenderer.invoke(BrowserControlChannel.Embedded, allowed),
};
