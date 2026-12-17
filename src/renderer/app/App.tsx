import './desktop.css';
import '@/shared/components/dialogs.css';

import { FolderIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import logo from '../../../resources/icons/logo.png';
import { drawioAppId, drawioCreateTool, drawioUpdateTool } from '../../../plugins/extensions/drawio/contracts.js';
import { browserLinkAddress } from '@shared/browser/browser-link.js';
import { useBrowserControl } from '@/features/browser/BrowserControl';
import { type BrowserOpenTarget, type RecordingOpenedRevision, webAddress } from '@shared/browser/browser.js';
import { localHtmlAddress } from '@shared/browser/local-html.js';
import { browserRecordingReference } from '@shared/browser/recording-reference.js';
import { BrowserLinkTarget } from '@shared/app/preferences.js';
import type { WorktreeAction, WorktreeState } from '@shared/cowork/worktrees.js';
import { defaultFileApp } from '@shared/preview/file-apps.js';
import { filePreviewKind } from '@shared/preview/file-preview.js';
import {
  type MessageHistoryAction, type ModelInfo, PermissionMode, type SelectedAttachment, SendReceipt, type SessionAction,
  Status, SteerReceipt, type WorkspaceSelection,
} from '@shared/protocol.js';
import { attachmentError, AttachmentList } from '@/features/cowork/components/composer/attachments/attachments';
import { Catalog } from '@/features/plugins/PluginsView';
import { useComputerSettings } from '@/features/plugins/settings/useComputerSettings';
import { useWebSearchSettings } from '@/features/plugins/settings/useWebSearchSettings';
import { ComposerAddMenu } from '@/features/cowork/components/composer/composer-add-menu';
import { ComposerAction, ComposerInput } from '@/features/cowork/components/composer/composer-input';
import { ComposerContext } from '@/features/cowork/components/composer/composer-context';
import { ComposerModelPicker } from '@/features/cowork/components/composer/composer-model-picker';
import { ComposerPermissionPicker } from '@/features/cowork/components/composer/composer-permission-picker';
import { useComposerSuggestions } from '@/features/cowork/components/composer/composer-suggestions';
import type { Reference } from '@/features/cowork/components/composer/references';
import { PlanModeChip, PresetControls, PresetLabel } from '@/features/cowork/components/composer/presets/preset-controls';
import { type ComposerCommand, planModeEnabled, presetCommands } from '@/features/cowork/components/composer/presets/preset-commands';
import { isPresetCommand, permissionCommand } from '@shared/cowork/presets';
import { BackgroundJobs } from '@/features/cowork/components/sessions/background-jobs';
import { ExternalConversationView, useExternalConversationCatalog } from '@/features/cowork/components/chat/external-conversations';
import { externalViewerKey, type ExternalViewerThread } from '@shared/app/external-access.js';
import { Conversation } from '@/features/cowork/components/chat/conversation';
import { FileScope } from '@/features/cowork/components/chat/file-links';
import { CopyButton, WebLinkScope } from '@/features/cowork/components/chat/markdown';
import { MessageWebpageScope } from '@/features/cowork/components/chat/message-webpages';
import { Dictation } from '@/features/speech/speech';
import { worktreeMessages } from '@/features/cowork/worktree-messages';
import { chatWidthProgress, ComposerColumn, ProjectPicker, WorktreeChoice } from '@/features/cowork/components/display/workspace/home';
import { i18nService } from '@/services/i18n';
import { Questions } from '@/features/cowork/components/questions/questions';
import { Settings, type SettingsTarget } from '@/features/settings/Settings';
import { useAppUpdate } from '@/features/settings/updates/use-app-update';
import { AssistantPicker } from '@/features/agents/assistants';
import { usePreferences } from '@/services/rendererPreferences';
import { Sidebar } from '@/app/shell/Sidebar';
import { useToast } from '@/app/shell/toast-context';
import type { DesktopPage } from '@/app/shell/NavigationRail';
import { SchedulePage } from '@/features/scheduled-tasks/components/schedule-dialog';
import { useSchedules } from '@/features/scheduled-tasks/schedules';
import { FileApproval } from '@/features/cowork/components/approvals/workspace';
import { WorkspacePicker } from '@/features/cowork/components/sessions/workspace-picker';
import { Panel } from '@/features/cowork/components/display/panel';
import type { SummaryTab } from '@/features/cowork/components/display/summary/session-summary';
import { WorkspaceFileApps } from '@/features/cowork/components/shared/file-type-icon';
import type { WorkspaceFileRequest } from '@/features/cowork/components/preview/files';
import type { TurnReviewRequest } from '@/features/cowork/components/preview/turn-review-request';
import { WorkspaceSidebarIcon } from '@/features/cowork/components/display/tabs/panel-tabs';
import { AppPermissionDialog } from '@/features/cowork/components/mcpApps/app-permission';
import { MessageAppProvider } from '@/features/cowork/components/mcpApps/message-app-scope';
import { useDrawioEditors } from '@/features/cowork/components/mcpApps/drawio-editors';

const labels = {
  zh: {
    queue: '排队发送', queued: '回答完成后发送', unqueue: '撤回到草稿', held: '本轮未正常完成，排队消息已退回原对话草稿。',
    steer: '引导', steerTitle: '让当前任务的下一步使用这条消息',
    steerAccepted: '引导已接纳。',
    steerUnavailable: '当前还不能引导新步骤，消息已退回草稿。',
    steerUnknown: '无法确认引导是否已接纳，请先查看本轮记录。',
    newChat: '新对话', openSidebar: '打开侧边栏', plugins: '插件',
    selectFolder: '选择工作目录', changeFolder: '更改工作目录', openFolder: '打开文件夹', openFolderFailed: '打开文件夹失败。',
    missingFolder: '该文件夹已不可用，工作目录未切换。',
    worktreeStarting: '正在准备工作树…',
    subtaskWorking: '子智能体运行中',
    worktreeNotSent: '首条消息未发送，草稿已保留。',
    worktreeDraftLocation: '切回先前的工作目录即可继续编辑草稿。',
    worktreeUnknown: '无法确认首条消息是否已发送，请先检查目标工作树里的会话。',
    retainedWorktree: '原消息文字已保留，可复制取回。',
    setup: '先在设置中连接模型，即可开始对话。', help: '把想做的事告诉我，我们一起慢慢完成。',
    greetings: ['夜深了，事情做不完也可以明天继续', '早上好，新的一天，从一件小事开始',
      '中午好，接下来的事我们一起理一理', '下午好，今天想一起做点什么？', '晚上好，今天过得怎么样？'],
    planDraft: '描述你想规划的任务', goalDraft: '描述你想完成的目标', removeGoal: '移除 /goal 命令',
    goalAttachments: '请移除附件后发送目标。', presetFailed: '操作未完成，请重试。',
    compacted: '已压缩上下文。', nothingToCompact: '暂无可压缩的历史消息。', compactFailed: '上下文压缩未完成。',
    draft: '分配一个任务或提问任何问题', send: '发送消息', stop: '停止', stopping: '正在停止', stopped: '已停止',
    starting: '正在启动', reconnect: '重新连接会话', loading: '正在连接会话…', failed: '操作未完成，请检查运行状态。',
    recordingUnavailable: '找不到此消息中的录制版本或其原始工作目录。',
    startupFailed: '会话引擎未能就绪。请重启应用，或查看数据目录中的 logs。',
    messageActionFailed: '更新消息失败。', retainedEdit: '已保留编辑内容，可复制取回。', dismiss: '关闭',
    branchCreated: '已创建分支，可在会话列表中打开。', copyCreated: '已创建副本，可在会话列表中打开。',
    discard: '当前图表有未保存的更改，确定放弃吗？',
    unknown: '无法确认这次执行的结果，请勿重复发送。可新建对话继续。', blocked: '本轮请求已被阻止。请调整问题后继续。',
    failure: {
      connection: '无法连接模型服务，请检查网络和服务地址。', auth: '认证未通过，请在设置中检查密钥或访问权限。',
      model: '模型不可用，请在设置中检查模型名称。', limit: '已达到请求限制，请稍后再试或缩短输入。',
      unknown: '本轮未完成，你可以继续提问。',
    },
  },
  en: {
    queue: 'Queue next', queued: 'Send after reply', unqueue: 'Return to draft', held: 'The reply did not finish. The queued message is back in its original draft.',
    steer: 'Steer', steerTitle: 'Use this message in the next step of the current task',
    steerAccepted: 'Steering accepted.',
    steerUnavailable: 'Steering is unavailable at this point. The message is back in your draft.',
    steerUnknown: 'Could not confirm whether steering was accepted. Check this turn before sending again.',
    newChat: 'New chat', openSidebar: 'Open sidebar', plugins: 'Plugins',
    selectFolder: 'Choose working directory', changeFolder: 'Change working directory',
    openFolder: 'Open folder', openFolderFailed: 'Failed to open folder.',
    missingFolder: 'This folder is no longer available. The working directory did not change.',
    worktreeStarting: 'Preparing worktree…',
    subtaskWorking: 'Subagent running',
    worktreeNotSent: 'Your first message is still a draft.',
    worktreeDraftLocation: 'Return to the previous working directory to continue editing the draft.',
    worktreeUnknown: 'Could not confirm delivery of the first message. Check the conversation in the destination worktree before sending again.',
    retainedWorktree: 'Your original message is available to copy.',
    setup: 'Connect a model in Settings to start chatting.', help: 'Tell me what you’d like to do and we can work through it together.',
    greetings: ['It’s late. We can pick this up tomorrow.', 'Good morning, let’s start with one small thing.',
      'Hello, let’s sort out what comes next.', 'Good afternoon, what shall we work on?', 'Good evening, how was your day?'],
    planDraft: 'Describe the task you want to plan', goalDraft: 'Describe your goal', removeGoal: 'Remove the /goal command',
    goalAttachments: 'Remove the attachments to submit the goal.', presetFailed: 'The action did not complete. Try again.',
    compacted: 'Context compacted.', nothingToCompact: 'There is no history to compact yet.', compactFailed: 'Context compaction did not complete.',
    draft: 'Assign a task or ask a question', send: 'Send message', stop: 'Stop', stopping: 'Stopping', stopped: 'Stopped',
    starting: 'Starting', reconnect: 'Reconnect to chat', loading: 'Connecting…', failed: 'Action incomplete. Check the runtime status.',
    recordingUnavailable: 'Could not open this recording revision from its original working folder.',
    startupFailed: 'The conversation engine is unavailable. Restart the app or check the logs in the data directory.',
    messageActionFailed: 'Could not update the message.', retainedEdit: 'Your edited text is available to copy.', dismiss: 'Dismiss',
    branchCreated: 'Branch created in the conversation list.', copyCreated: 'Copy created in the conversation list.',
    discard: 'Discard unsaved changes to the drawing?',
    unknown: 'The outcome is unknown. Avoid resending this request. Start a new chat to continue.',
    blocked: 'This request was blocked. Edit your question to continue.',
    failure: {
      connection: 'Cannot reach the model. Check your connection and service URL.',
      auth: 'Authentication failed. Check your API key or permissions in Settings.',
      model: 'Model unavailable. Check the model name in Settings.',
      limit: 'Request limit reached. Try again later or shorten your message.',
      unknown: 'This turn did not finish. You can continue chatting.',
    },
  },
};

function greetingIndex() {
  const hour = new Date().getHours();
  return hour < 5 || hour >= 23 ? 0 : hour < 11 ? 1 : hour < 14 ? 2 : hour < 18 ? 3 : 4;
}

type ComposerDraft = { text: string; command?: '/goal' };
type ExternalSelection = ExternalViewerThread | { pendingChromeId: string };

export function Desktop() {
  const { browserWebLinkTarget, browserHtmlLinkTarget, showWorktreeCheckbox } = usePreferences();
  const externalHtmlAction = browserHtmlLinkTarget === BrowserLinkTarget.Chrome ? 'chrome'
    : browserHtmlLinkTarget === BrowserLinkTarget.System ? 'default' : undefined;
  const api = window.harness;
  const language = i18nService.getLanguage();
  const t = labels[language];
  const [state, update] = useState<Snapshot>();
  const drawing = useDrawioEditors(t.discard, state?.sessionId);
  const browserControl = useBrowserControl(state?.sessionId ?? '');
  const [model, setModel] = useState<ModelInfo>();
  const [settings, showSettings] = useState<false | SettingsTarget>(false);
  const appUpdate = useAppUpdate(!!settings);
  const [page, setPage] = useState<DesktopPage>('chat');
  const [viewedExternal, setViewedExternal] = useState<ExternalSelection>();
  const { rows: externalRows, officialMore, refresh: refreshExternalCatalog, more: moreOfficial } = useExternalConversationCatalog();
  const selectedExternal = viewedExternal && ('pendingChromeId' in viewedExternal
    ? externalRows.find(row => row.source === 'chrome' && row.inCurrentScope && row.id === viewedExternal.pendingChromeId)
    : externalRows.find(row => externalViewerKey(row) === externalViewerKey(viewedExternal)) ?? viewedExternal);
  useEffect(() => {
    if (viewedExternal && 'pendingChromeId' in viewedExternal && selectedExternal) {
      setViewedExternal(current => current === viewedExternal ? selectedExternal : current);
    }
  }, [viewedExternal, selectedExternal]);
  const [showBuiltinPlugins, revealBuiltinPlugins] = useState(false);
  const [pluginReference, setPluginReference] = useState<Reference>();
  const plugins = page === 'plugins';
  const computer = useComputerSettings(plugins || !!settings);
  const webSearch = useWebSearchSettings(plugins);
  const showingChat = page === 'chat';
  const composerVisible = showingChat && !settings;
  const [workspace, showWorkspace] = useState(false);
  const [fileRequest, openFile] = useState<WorkspaceFileRequest & { sessionId: string; review?: true }>();
  const [turnReviewRequest, requestTurnReview] = useState<(TurnReviewRequest & { sessionId: string })>();
  const deliveryOpenGeneration = useRef(0);
  const cancelDeliveryOpen = useCallback(() => { deliveryOpenGeneration.current++; }, []);
  const [summaryRequest, requestSummaryTab] = useState<{ sessionId: string; tab: SummaryTab }>();
  const [browserRequest, openBrowserPage] = useState<{ sessionId: string; target: BrowserOpenTarget }>();
  const [recordingRequest, openRecordingReview] = useState<{ workspace?: string; revision: RecordingOpenedRevision }>();
  const [failed, fail] = useState(false);
  const showToast = useToast();
  const [composerFeedback, setComposerFeedback] = useState<{ sessionId: string; text: string }>();
  const [failedEdit, setFailedEdit] = useState<{ sessionId: string; text: string; worktree?: true }>();
  const [waiting, setWaiting] = useState(false);
  const [browserOwner, keepBrowser] = useState('');
  const [drafts, setDrafts] = useState<Record<string, ComposerDraft>>({});
  const [queued, setQueued] = useState<{ sessionId: string; runId: string; text: string; files: SelectedAttachment[] }>();
  const consumed = useRef<typeof queued>();
  const [fileDrafts, setFileDrafts] = useState<Record<string, SelectedAttachment[]>>({});
  const [greeting] = useState(greetingIndex);
  const [jump, locate] = useState<{ sessionId: string; messageId: string; query: string }>();
  const room = useRef<HTMLElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const workspaceToggle = useRef<HTMLButtonElement>(null);
  const [workspaceAnchor, anchorWorkspace] = useState<HTMLButtonElement>();
  const dismissWorkspace = useCallback(() => anchorWorkspace(undefined), []);
  const [worktreeInfo, setWorktreeInfo] = useState<{ workspace: string; snapshot?: WorktreeState; revision: number }>();
  const [worktreeSelection, setWorktreeSelection] = useState<{ sessionId: string; action: WorktreeAction }>();
  const [startingWorktree, setStartingWorktree] = useState(false);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [worktreeInspection, refreshWorktrees] = useState(0);
  const fileDirty = useRef(false);
  const leaveFile = useRef<() => boolean>();
  const setFileDirty = useCallback((value: boolean) => { fileDirty.current = value; }, []);
  const setFileNavigationCheck = useCallback((check?: () => boolean) => { leaveFile.current = check; }, []);
  const pending = useRef(false);
  const configured = !!model?.model;
  const workspacePath = state?.workspacePath === null ? undefined : state?.workspacePath ?? model?.workspace;
  const ready = configured && state?.status === Status.Ready && !waiting;
  const busy = state?.status === Status.Running || state?.status === Status.Stopping;
  const planning = planModeEnabled(state?.preset?.plan);
  const mainBusy = waiting || busy || state?.status === Status.Starting;
  const modelSwitchBlocked = mainBusy || state?.continuingSubtask === true;
  const locked = !configured || mainBusy;
  const branchAvailable = configured && !waiting && !creatingBranch && (ready || busy || state?.status === Status.Unknown);
  useLayoutEffect(() => {
    if (locked || settings) dismissWorkspace();
  }, [dismissWorkspace, locked, settings]);

  const perform = useCallback(async (action: () => Promise<void>, failure = t.failed) => {
    if (pending.current) return;
    pending.current = true;
    deliveryOpenGeneration.current++;
    setWaiting(true);
    try {
      await action();
    } catch {
      showToast(failure, 'warning');
    } finally {
      pending.current = false;
      setWaiting(false);
    }
  }, [showToast, t.failed]);

  const restoreDraft = useCallback((message: NonNullable<typeof queued>) => {
    setDrafts(current => ({
      ...current, [message.sessionId]: { ...current[message.sessionId],
        text: [message.text, current[message.sessionId]?.text].filter(Boolean).join('\n\n') },
    }));
    if (message.files.length) setFileDrafts(current => ({
      ...current, [message.sessionId]: [...message.files, ...(current[message.sessionId] ?? [])],
    }));
  }, []);
  const withdraw = useCallback(() => {
    if (!queued || consumed.current === queued) return;
    consumed.current = queued;
    setQueued(undefined);
    restoreDraft(queued);
  }, [queued, restoreDraft]);
  useLayoutEffect(() => {
    if (!queued) { consumed.current = undefined; return; }
    if (consumed.current === queued || !state) return;
    const same = state.sessionId === queued.sessionId;
    if (same && state.status === Status.Running && state.runId === queued.runId) return;
    if (!same || state.status !== Status.Ready || state.settledRunId !== queued.runId || state.outcome !== 'completed') {
      withdraw();
      showToast(t.held, 'warning');
      return;
    }
    if (waiting || pending.current) return;
    // Consume before IPC, including when the delivery receipt is lost.
    consumed.current = queued;
    setQueued(undefined);
    void perform(async () => {
      const tokens = queued.files.map(file => file.token);
      let unused = false;
      try {
        if (await api.send(queued.text, queued.sessionId, tokens, queued.runId) === SendReceipt.InvalidAttachments) {
          unused = true;
          restoreDraft(queued);
          showToast(attachmentError(), 'error');
        }
      } finally {
        // A missing receipt cannot distinguish rejection from acceptance.
        if (!unused) await Promise.allSettled(tokens.map(token => api.detach(token)));
      }
    }, t.unknown);
  }, [queued, state, waiting, perform, showToast, t.unknown, t.held, withdraw, restoreDraft, api]);

  useEffect(() => {
    const unsubscribe = api.subscribe(update);
    void api.modelInfo().then(info => {
      setModel(info);
      if (!info.model) showSettings('model');
    }).catch(() => fail(true));
    void api.state().then(first => update(current => current ?? first)).catch(() => fail(true));
    const beforeClose = (event: BeforeUnloadEvent) => {
      if (fileDirty.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', beforeClose);
    return () => {
      window.removeEventListener('beforeunload', beforeClose);
      unsubscribe();
    };
  }, [api]);

  useEffect(() => {
    if (state?.productName) document.title = state.productName;
  }, [state?.productName]);

  // Host reloads briefly report Starting with no identity. Keep the old panel
  // hidden until a real session arrives, regardless of which setting triggered it.
  const restarting = state?.status === Status.Starting && !state.sessionId;
  useLayoutEffect(() => {
    if (!restarting) keepBrowser(state?.sessionId ?? '');
  }, [restarting, state?.sessionId]);

  useLayoutEffect(() => {
    if (ready && !settings && showingChat && document.activeElement === document.body) {
      prompt.current?.focus({ preventScroll: true });
    }
  }, [settings, showingChat, ready, state?.sessionId]);

  const draftId = state?.sessionId;
  const showEmbeddedPage = useCallback((target: BrowserOpenTarget) => {
    if (!draftId) return;
    deliveryOpenGeneration.current++;
    setPage('chat');
    showWorkspace(true);
    openBrowserPage({ sessionId: draftId, target });
  }, [draftId]);
  const openEmbeddedPage = useCallback((input: string) => {
    const url = webAddress(input) ?? localHtmlAddress(input);
    if (url && url.length <= 4096) showEmbeddedPage(url);
  }, [showEmbeddedPage]);
  const webpageScope = useMemo(() => draftId
    ? { sessionId: draftId, visible: composerVisible && !restarting, open: openEmbeddedPage } : null,
  [draftId, composerVisible, restarting, openEmbeddedPage]);
  const newConversation = !!draftId && !!state && !state.messages.length && !state.sessions?.some(row => row.id === draftId);
  const selectingWorktree = showWorktreeCheckbox || workspaceAnchor ||
    (worktreeSelection?.sessionId === draftId && worktreeSelection?.action.type === 'switch');
  const worktreeWorkspace = newConversation && composerVisible && selectingWorktree ? workspacePath : undefined;
  useEffect(() => {
    if (!worktreeWorkspace) {
      setWorktreeInfo(undefined);
      return;
    }
    let current = true;
    const receive = (snapshot?: WorktreeState) => {
      if (current) setWorktreeInfo({ workspace: worktreeWorkspace, snapshot, revision: worktreeInspection });
    };
    void api.worktrees.inspect().then(info => receive(info.workspace === worktreeWorkspace ? info : undefined), () => receive());
    return () => { current = false; };
  }, [api, worktreeWorkspace, draftId, worktreeInspection]);
  useEffect(() => {
    if (!showWorktreeCheckbox) {
      setWorktreeSelection(current => current?.action.type === 'create' ? undefined : current);
    }
  }, [showWorktreeCheckbox]);
  const composerDraft = draftId ? drafts[draftId] : undefined;
  const goalCommand = composerDraft?.command;
  const promptLabel = goalCommand ? t.goalDraft : planning ? t.planDraft : t.draft;
  useLayoutEffect(() => () => { deliveryOpenGeneration.current++; }, [draftId, workspacePath, composerVisible]);
  const [goalEditor, showGoalEditor] = useState<string>();
  useEffect(() => {
    showGoalEditor(undefined);
    setComposerFeedback(undefined);
  }, [composerVisible, draftId]);
  const appendDraft = useCallback((text: string) => {
    if (!draftId) return;
    setDrafts(current => ({ ...current, [draftId]: {
      ...current[draftId], text: [current[draftId]?.text, text].filter(Boolean).join('\n\n'),
    } }));
    prompt.current?.focus();
  }, [draftId]);

  const scheduleSessionId = startingWorktree ? '' : state?.sessionId ?? '';
  const canRunSchedule = !!scheduleSessionId && ready && !settings && !plugins && !drawing.open && !queued;
  const scheduleController = useSchedules({ sessionId: scheduleSessionId, revision: state?.scheduleRevision });
  const [extensions, setExtensions] = useState<Awaited<ReturnType<typeof api.extensions>>>([]);
  useEffect(() => {
    if (!draftId || plugins) return;
    let live = true;
    void api.extensions().then(rows => { if (live) setExtensions(rows); }, () => {});
    return () => { live = false; };
  }, [api, draftId, plugins]);
  function chooseComposerCommand(command: ComposerCommand, remainingDraft?: string) {
    if (!draftId || !ready || state?.continuingSubtask || !composerVisible || pending.current) return;
    if (command.name === 'goal') {
      showGoalEditor(undefined);
      setComposerFeedback(undefined);
      setDrafts(current => ({ ...current, [draftId]: {
        text: remainingDraft ?? current[draftId]?.text ?? '', command: '/goal',
      } }));
      prompt.current?.focus({ preventScroll: true });
      return;
    }
    if (remainingDraft !== undefined) {
      setDrafts(current => ({ ...current, [draftId]: { text: remainingDraft } }));
    }
    void perform(async () => { await runComposerCommand(command.line); });
  }

  const commands = presetCommands(state?.preset, language);
  const suggestions = useComposerSuggestions({
    value: composerDraft?.text ?? '',
    input: prompt,
    setValue: text => {
      if (draftId) setDrafts(current => ({ ...current, [draftId]: { ...current[draftId], text } }));
    },
    chooseCommand: chooseComposerCommand,
    workspace: model?.workspace,
    commands: goalCommand || state?.continuingSubtask ? [] : commands,
    references: [
      ...(state?.sessions ?? []).flatMap(row => !row.archived && row.title ? [{ kind: 'session' as const, id: row.id, label: row.title }] : []),
      ...(state?.discoveredSkills ?? []).filter(row => row.modelInvocable !== false)
        .map(row => ({ kind: 'skill' as const, id: row.name, label: row.name })),
      ...extensions.filter(row => row.enabled && row.kind === 'plugin').map(row => ({ kind: 'plugin' as const, id: row.id, label: row.name })),
    ],
    disabled: !ready || !composerVisible,
  });

  const loaded = !!state && !!model;
  useLayoutEffect(() => {
    const pane = room.current;
    const workbench = pane?.parentElement;
    if (!pane || !workbench) return;
    const measure = () => {
      if (!pane.clientWidth) return;
      const progress = String(chatWidthProgress(workbench.clientWidth - pane.clientWidth));
      if (pane.style.getPropertyValue('--chat-width-progress') !== progress) {
        pane.style.setProperty('--chat-width-progress', progress);
      }
    };
    const resize = new ResizeObserver(measure);
    resize.observe(pane);
    resize.observe(workbench);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [loaded]);

  if (!state || !model) return <div className="splash">
    {failed ? <button onClick={() => window.location.reload()}>{t.reconnect}</button> : t.loading}
  </div>;

  const { sessionId, sessions = [], runId, question, approval, messages, status } = state;
  const title = sessions.find(row => row.id === sessionId)?.title || t.newChat;
  const draft = composerDraft?.text ?? '';
  const files = fileDrafts[sessionId] ?? [];
  const queuedHere = queued?.sessionId === sessionId ? queued : undefined;
  const canAttach = !goalCommand && configured && !waiting && (ready || status === Status.Running);
  const goalLine = goalCommand && draft.trim() ? goalCommand + ' ' + draft.trim().replace(/\s+/gu, ' ') : undefined;
  const canSubmit = ready && !state.continuingSubtask && (goalCommand ? !files.length && !!state.preset?.plan && isPresetCommand(goalLine)
    : !!draft.trim() || files.length > 0);
  const canQueue = !goalCommand && status === Status.Running && !!runId && !queued && !waiting && (!!draft.trim() || files.length > 0);
  const workspaceSwitchBlocked = locked || state.continuingSubtask === true;
  const workspacePicker = workspaceAnchor && !workspaceSwitchBlocked && !settings;
  const workspaceModel = workspacePath === model.workspace ? model : { ...model, workspace: workspacePath };
  const worktreeInspectionResult = worktreeInfo?.workspace === worktreeWorkspace ? worktreeInfo : undefined;
  const worktrees = worktreeInspectionResult?.snapshot;
  const worktreeAction = newConversation && worktreeSelection?.sessionId === sessionId &&
    worktreeSelection.action.workspace === workspacePath && (showWorktreeCheckbox || worktreeSelection.action.type === 'switch')
    ? worktreeSelection.action : undefined;
  function chooseWorktree(action?: WorktreeAction) {
    if (pending.current || !newConversation || (action && action.workspace !== workspacePath)) return;
    setWorktreeSelection(action ? { sessionId, action } : undefined);
  }
  const workspaceName = workspacePath?.split(/[\\/]/).filter(Boolean).at(-1) || workspacePath;
  const folderAction = workspacePath ? t.changeFolder : t.selectFolder;
  const error = !configured ? '' : status === Status.Unknown ? t.unknown : status === Status.Error ? (state.startupFailed ? t.startupFailed : t.failed) :
    state.failure ? t.failure[state.failure] : state.outcome === 'blocked' ? t.blocked : '';

  function appendAttachments(added: SelectedAttachment[]) {
    if (added.length) setFileDrafts(current => ({ ...current, [sessionId]: [...(current[sessionId] ?? []), ...added] }));
  }

  function queueDraft() {
    if (!canQueue || !runId || pending.current) return;
    setQueued({ sessionId, runId, text: draft.trim(), files });
    setDrafts(current => ({ ...current, [sessionId]: { text: '' } }));
    if (files.length) setFileDrafts(current => ({ ...current, [sessionId]: [] }));
    prompt.current?.focus();
  }

  function steerQueued() {
    if (!queuedHere || queuedHere.runId !== runId || !state?.steerAvailable ||
        pending.current || consumed.current === queuedHere) return;
    consumed.current = queuedHere;
    setQueued(undefined);
    void perform(async () => {
      const tokens = queuedHere.files.map(file => file.token);
      let unused = false;
      try {
        const receipt = await api.steer(queuedHere.text, queuedHere.sessionId, queuedHere.runId, tokens);
        if (receipt === SteerReceipt.Accepted) showToast(t.steerAccepted, 'success');
        else {
          unused = true;
          restoreDraft(queuedHere);
          showToast(receipt === SteerReceipt.InvalidAttachments ? attachmentError() : t.steerUnavailable, 'warning');
        }
      } finally {
        if (!unused) await Promise.allSettled(tokens.map(token => api.detach(token)));
      }
    }, t.steerUnknown);
  }

  function importAttachments(items: FileList) {
    if (!canAttach || pending.current) return;
    void perform(async () => {
      appendAttachments(await api.importAttachmentFiles(sessionId, Array.from(items)));
    }, attachmentError());
  }

  async function runComposerCommand(line: string) {
    setComposerFeedback(undefined);
    const compact = line === '/compact';
    try {
      const feedback = await api.preset(sessionId, line);
      if (feedback?.kind !== 'success') throw new Error('Preset command rejected');
      if (compact) setComposerFeedback({
        sessionId, text: feedback.sourceEventSeq === undefined ? t.nothingToCompact : t.compacted,
      });
      else if (feedback.text && (line === '/goal' || permissionCommand(line))) {
        setComposerFeedback({ sessionId, text: feedback.text });
      }
      return true;
    } catch {
      setComposerFeedback({ sessionId, text: compact ? t.compactFailed : t.presetFailed });
      return false;
    }
  }

  function removeGoalCommand() {
    setComposerFeedback(undefined);
    setDrafts(current => ({ ...current, [sessionId]: { text: current[sessionId]?.text ?? '' } }));
    prompt.current?.focus({ preventScroll: true });
  }

  function submit() {
    if (!canSubmit) return;
    const text = goalLine ?? draft.trim();
    const command = state?.preset && !files.length && isPresetCommand(text);
    if (worktreeAction && !command && !canLeave()) return;
    void perform(async () => {
      if (command) {
        if (!await runComposerCommand(text)) return;
      } else if (worktreeAction) {
        setStartingWorktree(true);
        try {
          const tokens = files.map(file => file.token);
          const result = await api.worktrees.start({ action: worktreeAction, sessionId, text, tokens }).catch(() => undefined);
          const nextModel = result?.model ?? await api.modelInfo().catch(() => undefined);
          if (nextModel) {
            if (nextModel.workspace !== workspacePath) drawing.close(currentDrawings);
            setModel(nextModel);
          }
          if (result?.status === 'notSent' || result?.status === 'invalidAttachments') {
            if (result.status === 'notSent') refreshWorktrees(count => count + 1);
            const message = result.status === 'invalidAttachments' ? attachmentError() :
              t.worktreeNotSent + ' ' + worktreeMessages[language][result.problem ?? 'unavailable'];
            showToast(result.model.workspace === workspacePath ? message : message + ' ' + t.worktreeDraftLocation, 'warning');
            return;
          }
          setWorktreeSelection(current => current?.sessionId === sessionId ? undefined : current);
          if (!result || result.status === 'unknown') {
            if (draft.trim()) setFailedEdit({ sessionId: result?.sessionId || sessionId, text: draft, worktree: true });
            showToast(t.worktreeUnknown, 'warning');
            if (!result) void Promise.allSettled(tokens.map(token => api.detach(token)));
          }
        } finally {
          setStartingWorktree(false);
        }
      } else if (await api.send(text, sessionId, files.map(file => file.token)) === SendReceipt.InvalidAttachments) {
        showToast(attachmentError(), 'error');
        return;
      }
      if (files.length) setFileDrafts(current => ({ ...current, [sessionId]: [] }));
      setDrafts(current => current[sessionId] === composerDraft ? { ...current, [sessionId]: { text: '' } } : current);
    }, worktreeAction && !command ? t.worktreeUnknown : undefined);
  }

  const currentDrawings = { sessionIds: [sessionId] };
  const canChangeSession = () => !state.continuingSubtask && leaveFile.current?.() !== false;
  const canLeave = () => canChangeSession() && drawing.allowClose(currentDrawings);
  const canOpenScheduledSession = (id: string) => id === sessionId ||
    (!locked && (sessions.some(item => item.id === id && !item.archived) || state.draftSessionIds?.includes(id) === true));
  function changeSession(action: () => Promise<void>) {
    if (pending.current || !canChangeSession()) return;
    locate(undefined);
    void perform(action);
  }
  function chooseModel(id: string) {
    if (id === model?.activeId || modelSwitchBlocked || pending.current || !canChangeSession()) return;
    void perform(async () => {
      const next = await api.configure({ type: 'activate', id });
      locate(undefined);
      setModel(next);
    });
  }
  function returnToChat() {
    setViewedExternal(undefined);
    setPage('chat');
    if (approval) requestAnimationFrame(() => document.querySelector<HTMLElement>('#deny-once')?.focus());
  }
  function openExternal(thread: ExternalSelection) {
    if (page === 'chat' && !canChangeSession()) return;
    setViewedExternal(thread);
    setPage('external');
    if ('pendingChromeId' in thread) refreshExternalCatalog();
  }
  function openSession(id: string, hit?: { messageId: string; query: string }) {
    const chrome = externalRows.find(row => row.source === 'chrome' && row.inCurrentScope && row.id === id);
    if (sessions.some(row => row.id === id && row.source === 'chrome' && row.running)) {
      return openExternal(chrome ?? { pendingChromeId: id });
    }
    if (chrome && (locked || !chrome.canContinue || chrome.status !== Status.Ready)) return openExternal(chrome);
    const target = hit && { ...hit, sessionId: id };
    if (id === sessionId) {
      returnToChat();
      locate(target);
    } else changeSession(async () => {
      await api.select(sessionId, id);
      returnToChat();
      locate(target);
    });
  }
  async function createBranch(targetId: string, action: Extract<SessionAction, { type: 'fork' | 'duplicate' }>) {
    if (!branchAvailable || pending.current) return false;
    const background = !ready || !!queued || !canChangeSession();
    const failure = action.type === 'fork' ? t.messageActionFailed : t.failed;
    const create = async () => {
      const active = await api.manage(sessionId, targetId, background ? { ...action, background: true } : action);
      if (background || active === sessionId) showToast(action.type === 'fork' ? t.branchCreated : t.copyCreated, 'success');
      else locate(undefined);
    };
    if (background) {
      setCreatingBranch(true);
      try {
        await create();
        return true;
      } catch {
        showToast(failure, 'warning');
        return false;
      } finally {
        setCreatingBranch(false);
      }
    }
    let created = false;
    await perform(async () => {
      await create();
      created = true;
    }, failure);
    return created;
  }
  async function applyMessageHistory(action: MessageHistoryAction) {
    if (action.type === 'fork') return createBranch(sessionId, action);
    if (!ready || state.continuingSubtask || queued || pending.current) return false;
    const row = messages.findLast(message => message.role === 'user');
    if (row?.id !== action.messageId || !row.canEdit) return false;
    const affectedDrawings = messages.slice(messages.indexOf(row) + 1).flatMap(message =>
      message.mcpView && (message.toolName === drawioCreateTool || message.toolName === drawioUpdateTool)
        ? [{ appId: drawioAppId, sessionId, tool: message.toolName, seq: message.mcpView.seq, resultId: message.mcpView.resultId }]
        : []);
    if (affectedDrawings.length && !drawing.allowClose(affectedDrawings)) return false;
    let applied = false;
    await perform(async () => {
      if (affectedDrawings.length) drawing.close(affectedDrawings);
      try {
        await api.manage(sessionId, sessionId, action);
      } catch (error) {
        // An uncertain receipt must not put the edit back in the sendable draft.
        if (action.type === 'edit' && action.text.trim()) setFailedEdit({ sessionId, text: action.text });
        throw error;
      }
      if (action.type === 'edit') setFailedEdit(edit => edit?.sessionId === sessionId ? undefined : edit);
      applied = true;
    }, t.messageActionFailed);
    return applied;
  }
  function changeWorkspace(selection: WorkspaceSelection) {
    if (locked || pending.current || !canLeave()) return;
    const previous = model?.workspace;
    void perform(async () => {
      const next = await api.workspace(selection);
      if (next.workspace !== previous) {
        drawing.close(currentDrawings);
        setWorktreeSelection(undefined);
      }
      setModel(next);
      if (typeof selection === 'object' && next.workspace !== selection.recent)
        showToast(t.missingFolder, 'warning');
    });
  }
  function selectWorkspace(anchor: HTMLButtonElement) {
    if (workspaceSwitchBlocked || pending.current) return;
    if (newConversation && anchor !== workspaceAnchor) refreshWorktrees(count => count + 1);
    anchorWorkspace(current => current === anchor ? undefined : anchor);
  }

  function revealConversationFile(request: WorkspaceFileRequest & { review?: true }) {
    showWorkspace(true);
    openFile({ sessionId, ...request });
  }

  function openTurnReview(request: TurnReviewRequest) {
    cancelDeliveryOpen();
    requestTurnReview({ ...request, sessionId });
    showWorkspace(true);
  }

  function openConversationFile(path: string, review?: true, navigationSuffix?: string, messageId?: string) {
    const generation = ++deliveryOpenGeneration.current;
    if (!review && browserRecordingReference(path)) {
      if (!sessionId || (!messageId && !workspacePath)) return;
      void api.browser.openRecordingRevision(sessionId, path, messageId).catch(() => null).then(revision => {
        if (generation !== deliveryOpenGeneration.current) return;
        if (revision) {
          openRecordingReview({ workspace: workspacePath, revision });
          showWorkspace(true);
        } else if (revision === null) showToast(t.recordingUnavailable, 'warning');
      });
      return;
    }
    if (!workspacePath) return;
    if (!review && filePreviewKind(path) === 'html') {
      if (externalHtmlAction)
        void api.files.open(workspacePath, path, externalHtmlAction, navigationSuffix).catch(() => false)
          .then(ok => { if (!ok) showToast(t.failed, 'error'); });
      else showEmbeddedPage({ workspace: workspacePath, localHtml: path, navigationSuffix });
      return;
    }
    revealConversationFile({ path, review });
  }

  function openTranscriptLink(event: MouseEvent<HTMLDivElement>) {
    const action = (event.target as Element).closest<HTMLElement>('button[data-file-path], button[data-review-path], button[data-web-url]');
    const web = browserLinkAddress(action?.dataset.webUrl);
    if (web) {
      if (browserWebLinkTarget === BrowserLinkTarget.Embedded) openEmbeddedPage(web);
      else {
        const external = browserWebLinkTarget === BrowserLinkTarget.Chrome ? api.openChromeBrowserLink : api.openSystemBrowserLink;
        void external(web).catch(() => false).then(ok => { if (!ok) showToast(t.failed, 'error'); });
      }
      return;
    }
    const review = action?.dataset.reviewPath;
    const path = review ?? action?.dataset.filePath;
    const messageId = action?.closest<HTMLElement>('.chat-group--user[data-message-id]')?.dataset.messageId;
    if (path) openConversationFile(path, review ? true : undefined, action?.dataset.fileSuffix, messageId);
  }

  async function openDeliveryFile(path: string) {
    if (!workspacePath || !sessionId) return;
    const generation = ++deliveryOpenGeneration.current;
    const kind = filePreviewKind(path);
    const externalAction = kind === 'html' ? externalHtmlAction : undefined;
    if (!externalAction) {
      if (defaultFileApp(state?.apps, path)) {
        revealConversationFile({ path });
        return;
      }
      if (kind === 'html') {
        showEmbeddedPage({ workspace: workspacePath, localHtml: path });
        return;
      }
      if (kind && kind !== 'drawio') {
        const preview = await api.files.preview(workspacePath, path).catch(() => null);
        if (generation !== deliveryOpenGeneration.current) return;
        if (!preview) {
          showToast(t.failed, 'error');
          return;
        }
        if (preview.type !== 'binary' && preview.type !== 'large' && preview.type !== 'invalid-text') {
          revealConversationFile({ path, preview });
          return;
        }
      }
    }
    const opened = await api.files.open(workspacePath, path, externalAction ?? 'default').catch(() => false);
    if (!opened && generation === deliveryOpenGeneration.current) showToast(t.failed, 'error');
  }

  function hideWorkspace() {
    deliveryOpenGeneration.current++;
    showWorkspace(false);
  }

  function openSummaryTab(tab: SummaryTab) {
    deliveryOpenGeneration.current++;
    showWorkspace(true);
    requestSummaryTab({ sessionId, tab });
  }

  async function openWorkspaceFolder(path: string) {
    if (!await api.files.open(path, '', 'reveal').catch(() => false)) showToast(t.openFolderFailed, 'error');
  }

  function removeChats(ids: string[]) {
    if (locked || (ids.includes(sessionId) && !canChangeSession()) || !drawing.allowClose({ sessionIds: ids })) return;
    void perform(async () => {
      // Keep the active identity valid until every other requested chat is removed.
      const order = ids.filter(id => id !== sessionId);
      if (ids.includes(sessionId)) order.push(sessionId);
      for (const id of order) {
        await api.manage(sessionId, id, { type: 'delete' });
        drawing.close({ sessionIds: [id] });
        setDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
        if (fileDrafts[id]?.length) {
          setFileDrafts(current => ({ ...current, [id]: [] }));
          await Promise.all(fileDrafts[id].map(file => api.detach(file.token)));
        }
      }
    });
  }

  const projectPicker = !messages.length && <ProjectPicker path={workspacePath} defaultPath={model.defaultWorkspace}
    disabled={workspaceSwitchBlocked || drawing.open} expanded={!!workspacePicker && workspaceAnchor.id === 'home-project'}
    onSelect={selectWorkspace} />;

  return <div className="desktop">
    <AppPermissionDialog />
    <Sidebar sessionId={sessionId} sessionGroupScope={state.sessionGroupScope}
      loadingConversation={!!sessionId && (waiting || status === Status.Starting)}
      sessions={sessions} locked={locked} branchAvailable={branchAvailable} busy={busy} workspacePending={startingWorktree}
      externalRows={externalRows} viewedExternal={page === 'external' ? selectedExternal : undefined}
      onExternalSelect={openExternal} onExternalRefresh={refreshExternalCatalog} officialMore={officialMore} onOfficialMore={moreOfficial}
      navigationLocked={state.continuingSubtask || (locked && !(status === Status.Running && state.canSwitchSession && !queued && !waiting))}
      folder={workspacePath} onDelete={removeChats}
      scheduleBadge={{ unread: scheduleController.unread, failed: scheduleController.failed }}
      draftIds={state.draftSessionIds}
      onManage={(targetId, action) => {
        if (action.type === 'duplicate') return void createBranch(targetId, action);
        if (locked) return;
        const manage = () => api.manage(sessionId, targetId, action);
        if (action.type === 'archive' && action.archived && targetId === sessionId) changeSession(manage);
        else void perform(manage);
      }}
      page={page} minContent={workspace ? 720 : 320}
      onPage={next => {
        if (plugins && waiting) return;
        revealBuiltinPlugins(false);
        setPluginReference(undefined);
        setViewedExternal(undefined);
        setPage(next);
      }}
      onSettings={() => showSettings('general')}
      onNew={() => changeSession(async () => { await api.newSession(sessionId); returnToChat(); })}
      onSelect={openSession} />
    {plugins && <Catalog key={pluginReference?.id} model={model} state={state} waiting={waiting} showBuiltins={showBuiltinPlugins}
      computer={computer} webSearch={webSearch} reference={pluginReference} onReturn={returnToChat}
      onModelSettings={() => showSettings('model')} />}
    {page === 'external' && <ExternalConversationView
      key={selectedExternal && externalViewerKey(selectedExternal)} thread={selectedExternal} close={returnToChat}
      loadingThread={!!viewedExternal && !selectedExternal}
      continueConversation={selectedExternal?.canContinue && selectedExternal.status === Status.Ready && !workspaceSwitchBlocked &&
        !sessions.some(row => row.id === selectedExternal.id && row.source === 'chrome' && row.running)
        ? () => openSession(selectedExternal.id) : undefined} />}
    {page === 'schedules' && <SchedulePage controller={scheduleController} sessionId={sessionId}
      sessionTitle={id => id === sessionId ? title : sessions.find(row => row.id === id)?.title}
      canCreate={!!sessionId && configured && status !== Status.Starting}
      canRun={canRunSchedule} awaitingUser={!!(question || approval)}
      sessionRunning={id => id === sessionId ? busy : sessions.some(row => row.id === id && row.running)}
      onClose={returnToChat}
      canOpenSession={canOpenScheduledSession}
      onOpenSession={id => {
        if (id === sessionId) {
          returnToChat();
        } else if (canOpenScheduledSession(id)) {
          changeSession(async () => {
            await api.select(sessionId, id);
            setPage('chat');
          });
        }
      }} />}
    {workspacePicker && <WorkspacePicker anchor={workspaceAnchor} model={workspaceModel}
      worktrees={worktreeInspectionResult?.revision === worktreeInspection ? worktrees : undefined}
      worktreeAction={worktreeAction} onWorktree={newConversation ? chooseWorktree : undefined}
      onDismiss={dismissWorkspace} onSelect={changeWorkspace} />}
    <MessageAppProvider editors={drawing} liveSessions={status === Status.Ready && state.sessions
      ? [sessionId, ...state.sessions.map(item => item.id), ...(state.draftSessionIds ?? [])] : undefined}>
    <main className="workbench" hidden={!showingChat}>
      <section ref={room} className="room" data-home={!messages.length}>
        <header>
          <div className="chat-header-title">
            {(messages.length > 0 || title !== t.newChat) && <strong title={title}>{title}</strong>}
            {state.preset && !state.preset.selectable && <PresetLabel id={state.preset.id} />}
          </div>
          {messages.length > 0 && workspacePath && <button type="button" id="workspace-badge" title={workspacePath}
            aria-label={`${t.openFolder} · ${workspaceName}`} onClick={() => void openWorkspaceFolder(workspacePath)}>
            <FolderIcon aria-hidden="true" /><bdi dir="ltr">{workspaceName}</bdi>
          </button>}
          {messages.length > 0 && <button type="button" id="chat-workspace" title={folderAction}
            aria-label={folderAction} aria-haspopup="dialog" aria-expanded={!!workspacePicker && workspaceAnchor.id === 'chat-workspace'}
            disabled={workspaceSwitchBlocked} onClick={event => selectWorkspace(event.currentTarget)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 6h-7.2a2 2 0 0 1-1.4-.6L9.6 3.6A2 2 0 0 0 8.2 3H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2Z" />
              <path d="M7 11h10m-2.5-2.5L17 11l-2.5 2.5M17 16H7m2.5-2.5L7 16l2.5 2.5" />
            </svg>
          </button>}
          {messages.length > 0 && <div id="chat-actions" />}
          {!!state.jobs?.length && <BackgroundJobs sessionId={sessionId} jobs={state.jobs} />}
          {messages.length > 0 && <div id="chat-summary-slot" />}
          {!workspace && <button type="button" ref={workspaceToggle} data-testid="toggle-workspace"
            aria-controls="right-workspace" aria-expanded={false} aria-label={t.openSidebar} title={t.openSidebar}
            onClick={event => {
              const moveFocus = document.activeElement === event.currentTarget;
              showWorkspace(true);
              if (moveFocus) requestAnimationFrame(() => {
                if (document.activeElement === document.body)
                  document.querySelector<HTMLButtonElement>('#right-workspace [role=tab][aria-selected=true]')?.focus({ preventScroll: true });
              });
            }}><WorkspaceSidebarIcon /></button>}
        </header>
        <div className="thread" data-empty={!messages.length}>
          {!messages.length ? <div className="welcome">
            <img src={logo} alt={state.productName} />
            <h2>{t.greetings[greeting]}</h2>
            <p>{configured ? t.help : t.setup}</p>
          </div> : <div className="messages" onClick={openTranscriptLink}><FileScope.Provider value={workspacePath}><WebLinkScope.Provider value={true}><WorkspaceFileApps.Provider value={state.apps}>
            <MessageWebpageScope.Provider value={webpageScope}>
            <Conversation key={sessionId} state={state} onHistory={applyMessageHistory} canFork={branchAvailable}
              historyWaiting={!ready || !!queued || !!state.continuingSubtask}
              onSummary={{ openTab: openSummaryTab, openFile: openDeliveryFile }}
              onTurnReview={state.preset?.developerTools ? openTurnReview : undefined}
              onDragDelivery={workspacePath ? path => api.files.dragDelivery(sessionId, workspacePath, path) : undefined}
              onReference={reference => {
                if (reference.kind === 'session') {
                  if (!locked && reference.id !== sessionId && sessions.some(row => row.id === reference.id)) {
                    changeSession(() => api.select(sessionId, reference.id));
                  }
                } else {
                  setPluginReference(reference);
                  setPage('plugins');
                }
              }}
              jump={jump?.sessionId === sessionId ? jump : undefined} />
            </MessageWebpageScope.Provider>
          </WorkspaceFileApps.Provider></WebLinkScope.Provider></FileScope.Provider></div>}
          <ComposerColumn home={!messages.length}>
            {failedEdit?.sessionId === sessionId && <div className="message-edit-recovery" role="status">
              <span>{failedEdit.worktree ? t.retainedWorktree : t.retainedEdit}</span>
              <CopyButton text={failedEdit.text} />
              <button type="button" onClick={() => setFailedEdit(undefined)}>{t.dismiss}</button>
            </div>}
            {approval && runId && <FileApproval key={approval.id} approval={approval} workspace={workspacePath}
              disabled={waiting || status !== Status.Running}
              onDecide={allow => void perform(() => api.approve(runId, approval.id, allow))} />}
            {error && <p role="alert">{error}</p>}
            <div className="composer-context">
              <AssistantPicker model={model} disabled={locked || drawing.open} choose={target => {
                if (!model.activeId || locked || drawing.open || !canLeave()) return;
                const id = model.activeId;
                void perform(async () => setModel(await api.configure({ type: 'assistant', action: 'select', id, target })));
              }} />
              {state.preset ? <PresetControls key={sessionId} state={state.preset} disabled={!ready || !composerVisible}
                projectPicker={projectPicker}
                showPicker={ready && composerVisible && !messages.length && state.draftSessionIds?.includes(sessionId) === true}
                allowPause={state.goalPauseAvailable && composerVisible && !waiting} goalOpen={composerVisible && goalEditor === sessionId}
                onGoalOpen={open => {
                  showGoalEditor(open ? sessionId : undefined);
                  if (!open) prompt.current?.focus({ preventScroll: true });
                }}
                select={id => api.preset(sessionId, id)} run={line => api.preset(sessionId, line)} />
                : projectPicker && <div className="composer-context-pickers">{projectPicker}</div>}
              {newConversation && (showWorktreeCheckbox || worktreeAction?.type === 'switch') &&
                <WorktreeChoice workspace={workspacePath} worktrees={worktrees} action={worktreeAction}
                  problem={worktreeInspectionResult && !worktrees ? 'unavailable' : worktrees?.problem}
                  disabled={locked || drawing.open} onChange={chooseWorktree} />}
            </div>
            <div className="input-box" onDragOver={event => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none';
            }} onDrop={event => {
              if (!event.dataTransfer.files.length) return;
              event.preventDefault();
              importAttachments(event.dataTransfer.files);
            }}>
              {queuedHere && <div id="queued-input">
                <span title={[queuedHere.text, ...queuedHere.files.map(file => file.name)].filter(Boolean).join(' · ')}>
                  {t.queued} · {[queuedHere.text, ...queuedHere.files.map(file => file.name)].filter(Boolean).join(' · ')}
                </span>
                <button id="steer-queued" type="button" title={t.steerTitle}
                  disabled={!state.steerAvailable || waiting} onClick={steerQueued}>{t.steer}</button>
                <button id="withdraw-queued" type="button" onClick={withdraw}>{t.unqueue}</button>
              </div>}
              {files.length > 0 && <AttachmentList files={files} disabled={waiting} sessionId={sessionId}
                imageInput={model.execution?.imageInput === true}
                remove={token => void perform(async () => {
                  await api.detach(token);
                  setFileDrafts(current => ({ ...current, [sessionId]: (current[sessionId] ?? []).filter(file => file.token !== token) }));
                })} />}
              {suggestions.menu}
              <div className="composer-prompt" data-command={goalCommand}>
                {goalCommand && <button id="composer-goal-token" type="button" disabled={!ready && !busy}
                  title={t.removeGoal} aria-label={t.removeGoal} onClick={removeGoalCommand}>
                  <span>{goalCommand}</span><XMarkIcon aria-hidden="true" />
                </button>}
                <ComposerInput {...suggestions.inputProps} key={sessionId} id="prompt" ref={prompt} rows={messages.length ? 2 : 1}
                  value={draft} disabled={!ready && !busy} maxLength={goalCommand ? 4000 : undefined}
                  submitShortcut={busy ? canQueue ? queueDraft : undefined : submit}
                  placeholder={promptLabel} aria-label={promptLabel} onPaste={event => {
                    if (!event.clipboardData.files.length) return;
                    event.preventDefault();
                    importAttachments(event.clipboardData.files);
                  }} onChange={event => {
                    const text = event.target.value;
                    setComposerFeedback(undefined);
                    setDrafts(current => ({ ...current, [sessionId]: { ...current[sessionId], text } }));
                    suggestions.updateCaret(event.currentTarget);
                  }} onKeyDown={event => {
                    if (goalCommand && event.key === 'Backspace' && !event.currentTarget.selectionStart &&
                        !event.currentTarget.selectionEnd && !event.repeat) {
                      event.preventDefault();
                      removeGoalCommand();
                      return;
                    }
                    suggestions.onKeyDown(event);
                  }} />
              </div>
              <div className="controls">
                <div className="composer-leading">
                  <ComposerAddMenu key={'add:' + sessionId} canAttach={composerVisible && canAttach}
                    attach={() => void perform(async () => {
                      appendAttachments(await api.attach(sessionId));
                    }, attachmentError())}
                    commands={ready && composerVisible && !state.continuingSubtask ? commands : []}
                    chooseCommand={chooseComposerCommand} />
                  <ComposerPermissionPicker key={'permission:' + sessionId} mode={state.permissionMode ?? PermissionMode.Workspace}
                    disabled={!ready || !composerVisible}
                    choose={mode => { void perform(() => api.permissionMode(sessionId, mode)); }} />
                  {planning && <PlanModeChip
                    disabled={!composerVisible || waiting || (!ready && status !== Status.Running)}
                    exit={() => void perform(async () => { await runComposerCommand('/plan off'); })} />}
                  {ready && composerVisible && <Dictation key={'dictation:' + sessionId} append={appendDraft} />}
                  {startingWorktree ? <span role="status">{t.worktreeStarting}</span> : status === Status.Starting && <span>{t.starting}</span>}
                  {state.continuingSubtask && <span role="status">{t.subtaskWorking}</span>}
                  {state.outcome === 'aborted' && <span>{t.stopped}</span>}
                  {status === Status.Stopping && <span>{t.stopping}</span>}
                </div>
                <div className="composer-actions">
                  {status === Status.Running && runId && !queued &&
                    <button id="queue-next" type="button" disabled={!canQueue} onClick={queueDraft}>{t.queue}</button>}
                  {composerVisible && messages.length > 0 && <ComposerContext key={sessionId}
                    usage={state.contextUsage} canCompact={ready && !state.continuingSubtask && !!state.preset}
                    onModelSettings={ready && model.activeId && !model.fromEnv ? () => showSettings('model-context') : undefined}
                    onCompact={() => void perform(async () => { await runComposerCommand('/compact'); })} />}
                  <ComposerModelPicker model={model} disabled={modelSwitchBlocked || !composerVisible}
                    choose={chooseModel} />
                  {busy ? <ComposerAction id="stop" kind="stop" label={t.stop}
                    disabled={!runId || waiting || status === Status.Stopping}
                    onClick={() => { withdraw(); if (runId) void perform(() => api.stop(runId)); }} />
                    : <ComposerAction id="send" kind="send" label={t.send} disabled={!canSubmit} onClick={submit} />}
                </div>
              </div>
              {goalCommand && files.length > 0
                ? <output className="composer-command-feedback" role="status">{t.goalAttachments}</output>
                : composerFeedback?.sessionId === sessionId &&
                  <output className="composer-command-feedback" role="status">{composerFeedback.text}</output>}
            </div>
          </ComposerColumn>
        </div>
      </section>
      <Panel key={restarting ? browserOwner : sessionId} state={state} sessionId={restarting ? browserOwner : sessionId}
        model={workspaceModel} browserControl={browserControl} locked={locked}
        fileRequest={fileRequest?.sessionId === sessionId ? fileRequest : undefined}
        onFileOpened={() => openFile(undefined)}
        turnReviewRequest={turnReviewRequest?.sessionId === sessionId ? turnReviewRequest : undefined}
        onTurnReviewOpened={opened => requestTurnReview(current => current === opened ? undefined : current)}
        summaryRequest={summaryRequest?.sessionId === sessionId ? summaryRequest.tab : undefined}
        onSummaryOpened={() => requestSummaryTab(undefined)}
        onOpenSummaryFile={openDeliveryFile}
        onOpenTranscriptLink={openTranscriptLink}
        browserRequest={browserRequest?.sessionId === sessionId ? browserRequest : undefined}
        onBrowserOpened={source => openBrowserPage(current => current === source ? undefined : current)}
        recordingRequest={recordingRequest?.workspace === workspacePath &&
          recordingRequest?.revision.source.sessionId === sessionId ? recordingRequest.revision : undefined}
        onRecordingOpened={revision => openRecordingReview(current => current?.revision === revision ? undefined : current)}
        visible={showingChat && !settings && !restarting} hidden={!workspace || restarting} onReveal={() => showWorkspace(true)}
        onHide={() => {
          hideWorkspace();
          requestAnimationFrame(() => {
            const button = workspaceToggle.current;
            const focused = document.activeElement;
            if (button && (!focused || focused === document.body || focused.closest('#right-workspace'))) {
              button.focus({ preventScroll: true });
            }
          });
        }}
        onWorkspaceNavigation={cancelDeliveryOpen}
        onFileNavigationCheck={setFileNavigationCheck} onFileDirtyChange={setFileDirty}
        onPlugins={() => { revealBuiltinPlugins(true); setPluginReference(undefined); setPage('plugins'); }}
        onBrowserSettings={showSettings}
        onDraft={(value: string, images?: SelectedAttachment[]) => {
          if (value) setDrafts(current => ({ ...current, [sessionId]: {
            ...current[sessionId], text: [current[sessionId]?.text, value].filter(Boolean).join('\n'),
          } }));
          if (images) appendAttachments(images);
          requestAnimationFrame(() => prompt.current?.focus());
        }}
        onWorkspace={selectWorkspace} />
    </main>
    </MessageAppProvider>
    {question && runId && <Questions key={question.id} batch={question} runId={runId} sourceLabel={title}
      visible={composerVisible && !approval} disabled={waiting || status !== Status.Running} />}
    {settings && <Settings initial={settings} model={model} state={state} appUpdate={appUpdate} computer={computer} browserControl={browserControl}
      onOpenHistory={openEmbeddedPage}
      busy={busy || waiting || status === Status.Starting} onClose={() => showSettings(false)}
      onSave={async input => {
        const keepSession = 'type' in input && (
          (input.type === 'remove' && input.id !== model.activeId) ||
          (input.type === 'assistant' && input.action !== 'select' &&
            !(input.action === 'archive' && input.target === model.assistantId))
        );
        if (!keepSession && !canChangeSession()) return;
        const next = await api.configure(input);
        setModel(next);
        showSettings(false);
        setPage('chat');
      }} />}
  </div>;
}
