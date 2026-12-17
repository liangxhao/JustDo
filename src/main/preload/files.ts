import { ipcRenderer } from 'electron';

import { FileChannel, type FilesBridge } from '../../shared/preview/files.js';

import { fileTree } from './file-tree.js';

export const files: FilesBridge = {
  tree: fileTree,
  list: (workspace, path) => ipcRenderer.invoke(FileChannel.List, path, workspace),
  preview: (workspace, path) => ipcRenderer.invoke(FileChannel.Preview, path, workspace),
  previewImage: (workspace, path, source) => ipcRenderer.invoke(FileChannel.PreviewImage, { path, source }, workspace),
  previewMessageMedia: (sessionId, workspace, path) => ipcRenderer.invoke(FileChannel.PreviewMessageMedia, { sessionId, path }, workspace),
  releaseMessageMedia: url => ipcRenderer.invoke(FileChannel.ReleaseMessageMedia, url),
  layout: async (workspace, url, bounds) => (await ipcRenderer.invoke(FileChannel.PreviewLayout, { url, bounds }, workspace)) === true,
  open: async (workspace, path, action, navigationSuffix) =>
    (await ipcRenderer.invoke(FileChannel.Open, { path, action, navigationSuffix }, workspace)) === true,
  dragDelivery: async (sessionId, workspace, path) => (await ipcRenderer.invoke(FileChannel.DragDelivery, { sessionId, path }, workspace)) === true,
  review: workspace => ipcRenderer.invoke(FileChannel.Review, '', workspace),
  change: async (workspace, edit) => (await ipcRenderer.invoke(FileChannel.Change, edit, workspace)) === true,
};
