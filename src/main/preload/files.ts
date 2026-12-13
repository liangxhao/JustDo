import { ipcRenderer } from 'electron';

import { FileChannel, type FilesBridge } from '../../files.js';

export const files: FilesBridge = {
  list: (workspace, path) => ipcRenderer.invoke(FileChannel.List, path, workspace),
  preview: (workspace, path) => ipcRenderer.invoke(FileChannel.Preview, path, workspace),
  review: workspace => ipcRenderer.invoke(FileChannel.Review, '', workspace),
  change: async (workspace, edit) => (await ipcRenderer.invoke(FileChannel.Change, edit, workspace)) === true,
};
