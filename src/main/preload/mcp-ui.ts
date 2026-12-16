import { ipcRenderer } from 'electron';

import { type McpUiBridge, McpUiChannel, type McpUiEvent } from '../../shared/plugins/mcp-ui.js';

export const mcpUi: McpUiBridge = {
  open: (id, target) => ipcRenderer.invoke(McpUiChannel.Open, id, target),
  resources: id => ipcRenderer.invoke(McpUiChannel.Resources, id),
  layout: (id, bounds) => ipcRenderer.invoke(McpUiChannel.Layout, id, bounds),
  detach: id => ipcRenderer.invoke(McpUiChannel.Detach, id),
  close: id => ipcRenderer.invoke(McpUiChannel.Close, id),
  failed(listener) {
    const notify = (_event: Electron.IpcRendererEvent, id: string) => listener(id);
    ipcRenderer.on(McpUiChannel.Failed, notify);
    return () => { ipcRenderer.removeListener(McpUiChannel.Failed, notify); };
  },
  events(listener) {
    const notify = (_event: Electron.IpcRendererEvent, id: string, message: McpUiEvent) => listener(id, message);
    ipcRenderer.on(McpUiChannel.Event, notify);
    return () => { ipcRenderer.removeListener(McpUiChannel.Event, notify); };
  },
};
