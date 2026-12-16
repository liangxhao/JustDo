import { ipcRenderer } from 'electron';

import { type TerminalBridge, TerminalChannel } from '../../shared/app/terminal.js';

export const terminal: TerminalBridge = {
  agent: (sessionId, action) => ipcRenderer.invoke(TerminalChannel.Agent, action, sessionId),
  start: sessionId => ipcRenderer.invoke(TerminalChannel.Start, sessionId),
  read: ticket => ipcRenderer.invoke(TerminalChannel.Read, ticket),
  write: (ticket, data) => ipcRenderer.invoke(TerminalChannel.Write, ticket, data),
  resize: (ticket, size) => ipcRenderer.invoke(TerminalChannel.Resize, ticket, size),
  close: ticket => ipcRenderer.invoke(TerminalChannel.Close, ticket),
};
