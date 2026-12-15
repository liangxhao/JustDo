import { ipcRenderer } from 'electron';

import { TreeChannel, type FileTreeBridge, type TreeRequest } from '../../shared/preview/file-tree.js';

const call = (workspace: string, request: TreeRequest) => ipcRenderer.invoke(TreeChannel, request, workspace);

export const fileTree: FileTreeBridge = {
  clipboard: workspace => call(workspace, { action: 'clipboard' }),
  transfer: (workspace, path, mode) => call(workspace, { action: 'transfer', path, mode }),
  copyPath: (workspace, path) => call(workspace, { action: 'copy-path', path }),
  prepare: (workspace, mutation) => call(workspace, { action: 'prepare', mutation }),
  apply: (workspace, mutation, revision) => call(workspace, { action: 'apply', mutation, revision }),
};
