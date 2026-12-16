import { ipcRenderer } from 'electron';
import { WorktreeChannel, type WorktreeBridge } from '../../shared/cowork/worktrees.js';

export const worktrees: WorktreeBridge = {
  inspect: () => ipcRenderer.invoke(WorktreeChannel.Inspect),
  root: custom => ipcRenderer.invoke(WorktreeChannel.Root, custom),
  start: request => ipcRenderer.invoke(WorktreeChannel.Start, request),
};
