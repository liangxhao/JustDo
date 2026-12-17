import { contextBridge, ipcRenderer } from 'electron';
import { PluginCatalogChannel } from '../../shared/plugins/catalog.js';
import { WebSearchSettingsChannel } from '../../shared/plugins/web-search.js';

import { Channel, SendReceipt, SessionInspection, SteerReceipt, type SubtaskViewUpdate } from '../../shared/protocol.js';
import { RuntimeSettingsChannel } from '../../shared/agents/runtime-settings.js';
import { BackgroundChannel } from '../../shared/cowork/background.js';
import { PresetChannel } from '../../shared/cowork/presets.js';
import { ScheduleChannel, ScheduleResultChannel } from '../../shared/cowork/schedules.js';
import { ProxyChannel } from '../../shared/network/proxy.js';
import { ExternalAccessChannel } from '../../shared/app/external-access.js';
import type { ExternalViewerUpdate } from '../../shared/app/external-access.js';
import { BrowserLinkChannel } from '../../shared/network/browser-link.js';
import { MessageWebpageChannel } from '../../shared/browser/message-webpages.js';
import { OutboundHeaderChannel, OutboundHeaderPolicyChannel } from '../../shared/network/outbound-headers.js';
import { browser } from './browser.js';
import { browserControl } from './browser-control.js';
import { chrome } from './chrome.js';
import { files } from './files.js';
import { terminal } from './terminal.js';
import { mcpUi } from './mcp-ui.js';
import { application } from './application-settings.js';
import { appUpdate } from './autoUpdate.js';
import { worktrees } from './worktrees.js';
import { windowControls } from './window-controls.js';
import { importAttachmentFiles, importAttachments } from './attachments.js';

const api: Window['harness'] = {
  appUpdate,
  speech: {
    catalog: action => ipcRenderer.invoke(Channel.SpeechCatalog, action),
    microphone: scope => ipcRenderer.invoke(Channel.Microphone, scope),
    transcribe: wav => ipcRenderer.invoke(Channel.Transcribe, wav),
    synthesize: text => ipcRenderer.invoke(Channel.Synthesize, text),
    stop: kind => ipcRenderer.invoke(Channel.SpeechStop, kind),
  },
  browser, browserControl, chrome, files, terminal,
  messageWebpages: {
    open: source => ipcRenderer.invoke(MessageWebpageChannel.Open, source),
    layout: (id, bounds) => ipcRenderer.invoke(MessageWebpageChannel.Layout, id, bounds),
    close: id => ipcRenderer.invoke(MessageWebpageChannel.Close, id),
  },
  externalAccess: {
    status: () => ipcRenderer.invoke(ExternalAccessChannel.Status),
    configure: port => ipcRenderer.invoke(ExternalAccessChannel.Configure, port),
    rotate: () => ipcRenderer.invoke(ExternalAccessChannel.Rotate),
    copyConfiguration: value => ipcRenderer.invoke(ExternalAccessChannel.CopyConfiguration, value),
    copyWebSocket: () => ipcRenderer.invoke(ExternalAccessChannel.CopyWebSocket),
    list: () => ipcRenderer.invoke(ExternalAccessChannel.List),
    moreOfficial: () => ipcRenderer.invoke(ExternalAccessChannel.MoreOfficial),
    read: ref => ipcRenderer.invoke(ExternalAccessChannel.Read, ref),
    releaseView: ref => { void ipcRenderer.invoke(ExternalAccessChannel.ReleaseView, ref).catch(() => {}); },
    subscribe(listener) {
      const receive = (_event: Electron.IpcRendererEvent, update: ExternalViewerUpdate) => listener(update);
      ipcRenderer.on(ExternalAccessChannel.Update, receive);
      return () => ipcRenderer.off(ExternalAccessChannel.Update, receive);
    },
    preview: (ref, messageId, index) => ipcRenderer.invoke(ExternalAccessChannel.Preview, { ref, messageId, index }),
    officialProfile: () => ipcRenderer.invoke(ExternalAccessChannel.OfficialProfile),
    selectOfficialProfile: reset => ipcRenderer.invoke(ExternalAccessChannel.SelectOfficialProfile, reset),
  },
  openSystemBrowserLink: url => ipcRenderer.invoke(BrowserLinkChannel, url),
  mcpUi,
  application,
  worktrees,
  windowControls,
  computer: change => ipcRenderer.invoke(Channel.Computer, change),
  runtimeSettings: input => ipcRenderer.invoke(RuntimeSettingsChannel, input),
  defaultPermission: mode => ipcRenderer.invoke(Channel.DefaultPermission, mode),
  webSearchSettings: input => ipcRenderer.invoke(WebSearchSettingsChannel, input),
  preset: (sessionId, input) => ipcRenderer.invoke(PresetChannel, input, sessionId),
  background: (sessionId, action) => ipcRenderer.invoke(BackgroundChannel, action, sessionId),
  schedules: (sessionId, action) => ipcRenderer.invoke(ScheduleChannel, action, sessionId),
  scheduleResult: (sessionId, taskId, resultId) => ipcRenderer.invoke(ScheduleResultChannel, { taskId, resultId }, sessionId),
  preferences: patch => ipcRenderer.invoke(Channel.Preferences, patch),
  proxy: (scope, config) => ipcRenderer.invoke(ProxyChannel, scope, config),
  outboundHeaders: update => ipcRenderer.invoke(OutboundHeaderChannel, update),
  outboundHeaderPolicy: () => ipcRenderer.invoke(OutboundHeaderPolicyChannel),
  autoLaunch: enabled => ipcRenderer.invoke(Channel.AutoLaunch, enabled),
  modelProbe: input => ipcRenderer.invoke(Channel.ModelProbe, input),
  watchPermission(listener) {
    const receive = (_event: Electron.IpcRendererEvent, action: import('../../shared/protocol.js').AppPermission | null) => listener(action);
    ipcRenderer.on(Channel.AppPermission, receive);
    return () => ipcRenderer.removeListener(Channel.AppPermission, receive);
  },
  decideApp: (id, decision) => ipcRenderer.invoke(Channel.AppDecision, id, decision),
  side: (id, action, value) => ipcRenderer.invoke(Channel.Side, { id, action, value }),
  watchSide(listener) {
    const receive = (_event: Electron.IpcRendererEvent, id: string, state: Snapshot) => listener(id, state);
    ipcRenderer.on(Channel.SideUpdate, receive);
    return () => ipcRenderer.removeListener(Channel.SideUpdate, receive);
  },
  groups: (scope, groups) => ipcRenderer.invoke(Channel.Groups, scope, groups),
  modelInfo: () => ipcRenderer.invoke(Channel.ModelInfo),
  extensions: () => ipcRenderer.invoke(Channel.Extensions),
  pluginCatalog: action => ipcRenderer.invoke(PluginCatalogChannel, action),
  openExtensionFolder: id => ipcRenderer.invoke(Channel.OpenExtensionFolder, id),
  probeMcp: id => ipcRenderer.invoke(Channel.ProbeMcp, id),
  readMcpProbeResource: (id, uri, grant) => ipcRenderer.invoke(Channel.ReadMcpProbeResource, { id, uri, grant }),
  install: change => ipcRenderer.invoke(Channel.Install, change),
  manage: (sessionId, targetId, action) => ipcRenderer.invoke(Channel.Manage, { sessionId, targetId, action }),
  search: (sessionId, query) => ipcRenderer.invoke(Channel.Search, { sessionId, query }),
  subtaskView: input => ipcRenderer.invoke(Channel.SubtaskView, input),
  subtaskControl: input => ipcRenderer.invoke(Channel.SubtaskControl, input),
  watchSubtask(listener) {
    const receive = (_event: Electron.IpcRendererEvent, update: SubtaskViewUpdate) => listener(update);
    ipcRenderer.on(Channel.SubtaskUpdate, receive);
    return () => ipcRenderer.removeListener(Channel.SubtaskUpdate, receive);
  },
  sessionDiagnostics: (sessionId, targetId) =>
    ipcRenderer.invoke(Channel.Diagnostics, { sessionId, targetId, action: SessionInspection.Read }),
  copySessionId: (sessionId, targetId) =>
    ipcRenderer.invoke(Channel.Diagnostics, { sessionId, targetId, action: SessionInspection.CopyId }),
  copySessionDiagnostics: (sessionId, targetId) =>
    ipcRenderer.invoke(Channel.Diagnostics, { sessionId, targetId, action: SessionInspection.CopySummary }),
  exportSessionDiagnostics: (sessionId, targetId) =>
    ipcRenderer.invoke(Channel.Diagnostics, { sessionId, targetId, action: SessionInspection.ExportLog }),
  exportSession: (sessionId, targetId, format) => ipcRenderer.invoke(Channel.Export, { sessionId, targetId, format }),
  workspace: selection => ipcRenderer.invoke(Channel.Workspace, selection),
  permissionMode: (sessionId, mode) => ipcRenderer.invoke(Channel.PermissionMode, mode, sessionId),
  approve: async (runId, id, allow) => {
    if (!await ipcRenderer.invoke(Channel.Approve, { runId, id, allow })) throw new Error('Approval expired');
  },
  configure: input => ipcRenderer.invoke(Channel.Configure, input),
  select: (sessionId, targetId) => ipcRenderer.invoke(Channel.Select, targetId, sessionId),
  answer: async (runId, questionId, answers) => {
    if (!await ipcRenderer.invoke(Channel.Answer, { runId, questionId, answers })) throw new Error('Answer rejected');
  },
  state: () => ipcRenderer.invoke(Channel.Read),
  subscribe(listener) {
    const update = (_event: Electron.IpcRendererEvent, state: Snapshot) => listener(state);
    ipcRenderer.on(Channel.Update, update);
    return () => { ipcRenderer.removeListener(Channel.Update, update); };
  },
  attach: sessionId => ipcRenderer.invoke(Channel.Attach, sessionId),
  importAttachmentFiles,
  importAttachments,
  detach: token => ipcRenderer.invoke(Channel.Detach, token),
  previewAttachmentDraft: (sessionId, token) => ipcRenderer.invoke(Channel.PreviewAttachmentDraft, sessionId, token),
  preview: (sessionId, messageId, index) => ipcRenderer.invoke(Channel.Preview, { sessionId, messageId, index }),
  reviewTurn: (sessionId, seq, index) => ipcRenderer.invoke(Channel.ReviewTurn, { sessionId, seq, index }),
  send: async (text, sessionId, tokens = [], afterRunId) => {
    const receipt: unknown = await ipcRenderer.invoke(Channel.Send, { text, tokens, afterRunId }, sessionId);
    if (receipt === SendReceipt.Accepted || receipt === SendReceipt.InvalidAttachments) return receipt;
    throw new Error('Invalid message or attachments');
  },
  steer: async (text, sessionId, runId, tokens = []) => {
    const receipt: unknown = await ipcRenderer.invoke(Channel.Steer, { text, tokens, runId }, sessionId);
    if (receipt === SteerReceipt.Accepted || receipt === SteerReceipt.InvalidAttachments ||
        receipt === SteerReceipt.Unavailable) return receipt;
    throw new Error('Missing steering receipt');
  },
  stop: (runId) => ipcRenderer.invoke(Channel.Stop, runId),
  newSession: (sessionId) => ipcRenderer.invoke(Channel.New, null, sessionId),
};
contextBridge.exposeInMainWorld('harness', api);
