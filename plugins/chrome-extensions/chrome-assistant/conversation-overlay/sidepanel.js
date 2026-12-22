import { initializeAppearance } from './modules/appearance.js';
import { AppServerClient } from './modules/conversation-client.js';
import { BROWSER_ACTION_REQUEST, createSidePanelBrowserClient } from './modules/sidepanel-browser-client.js';
import {
  GLOBAL_SIDE_PANEL_PATH,
  PANEL_SCOPE_PREFERENCE,
  PANEL_SCOPE_TIMEOUT_MS,
  PanelScopeError,
  SidePanelMessage,
  openTabSidePanel,
  supportsGlobalSidePanel,
  tabIdFromSidePanelUrl,
} from './modules/tab-side-panel.js';
import { createWebLaunchPanel } from './modules/web-launch-panel.js';
import {
  chromeDisplayThread,
  isCurrentThreadRunning,
  isSettledTurnNotification,
  messagesFromThread,
  shouldShowTurnError,
} from './modules/sidepanel-state.js';
import { ChromeExtensionStream } from './modules/sidepanel-stream.js';
import { createMessageRenderer } from './modules/sidepanel-messages.js';
import { createRunActivityView } from './modules/sidepanel-activity.js';
import { createApprovalPanel } from './modules/sidepanel-approvals.js';
import { createQuestionPanel } from './modules/sidepanel-questions.js';
import { createWorkspacePicker } from './modules/sidepanel-workspace.js';
import { createComposerAddMenu } from './modules/sidepanel-add-menu.js';
import { conversationTitle, createConversationPicker } from './modules/sidepanel-conversations.js';
import {
  localizeSidePanel,
  sidePanelConnectionError,
  sidePanelText as t,
  withSidePanelConnectionVersions,
} from './modules/sidepanel-i18n.js';

void initializeAppearance();
localizeSidePanel(document);

const boundTabId = tabIdFromSidePanelUrl(document.URL, globalThis.chrome);
const globalPanel = document.URL === globalThis.chrome?.runtime?.getURL?.(GLOBAL_SIDE_PANEL_PATH);
const contextTabs = globalThis.chrome?.tabs;
const browserActions = createSidePanelBrowserClient();
const scopeButton = document.getElementById('panelScope');
const sessionSelect = document.getElementById('session');
const conversationPicker = createConversationPicker(sessionSelect, { onLoadMore: loadMoreSessions });
const messages = document.getElementById('messages');
const prompt = document.getElementById('prompt');
const send = document.getElementById('send');
const refreshButton = document.getElementById('refresh');
const settingsButton = document.getElementById('settings');
const includePage = document.getElementById('includePage');
const attachButton = document.getElementById('attach');
const fileInput = document.getElementById('fileInput');
const attachmentList = document.getElementById('attachments');
const permissionSelect = document.getElementById('permission');
const modelSelect = document.getElementById('model');
const errorLine = document.getElementById('error');
const compactionStatusLine = document.getElementById('composerCompactionStatus');
const decisionDialog = document.getElementById('decisionDialog');
const approvalRoot = document.getElementById('approvals');
const webConnectionCard = document.getElementById('webConnectionCard');
const activityView = createRunActivityView(document.getElementById('runActivity'));
const messageRenderer = createMessageRenderer(messages, {
  latestButton: document.getElementById('latest'),
  processDetailsButton: document.getElementById('processDetails'),
  readImage: async (threadId, source) =>
    (await client.request('chrome/thread/image', { threadId, source })).dataUrl,
  openDelivery: (threadId, source, sourceId) =>
    openThreadFile('chrome/thread/openDelivery', { threadId, source, ...(sourceId ? { sourceId } : {}) }),
  openMessageFile: (threadId, link) =>
    openThreadFile('chrome/thread/openMessageFile', { threadId, link }),
});

async function openThreadFile(method, params) {
  const { threadId } = params;
  const isCurrentThread = () => threadId && threadId === sessionSelect.value && threadId === subscribedThreadId;
  if (!isCurrentThread()) return;
  try {
    const result = await client.request(method, params);
    if (result?.opened !== true) throw new Error('Unable to open conversation file');
  } catch (error) {
    if (isCurrentThread()) throw error;
  }
}

let webLaunchPanel;
let sending = false;
let preparingWebSend = false;
let transportReady = false;
let sendingStartedAt = 0;
let submissionScopeThreadId = '';
let stoppingThreadId = '';
const pendingSubmissions = new Map();
const knownTurns = new Map();
const settledTurns = new Set();
const pendingCompactions = new Map();
let compactionFeedback;
let compactionConnection = 0;
const compactionPollDelays = [1_000, 2_000, 5_000, 10_000, 30_000];
const maxCompactionPolls = 35;
const APP_SERVER_METHOD_NOT_FOUND = -32601;
const compactionOutcomes = {
  completed: 'composerCompactCompleted', skipped: 'composerCompactSkipped',
  failed: 'composerCompactFailed', aborted: 'composerCompactAborted', unconfirmed: 'composerCompactUnconfirmed',
};
let activeThreadId = '';
let activeTurnId = '';
let pendingAttachments = [];
let attachmentDraftGeneration = 0;
let attachmentReadsInFlight = 0;
let composerReady = false;
let lastPermissionMode = '';
let refreshGeneration = 0;
let sessionDirectory = { entries: [], selected: null, nextCursor: null, cursors: new Set(), loading: true, error: null };
let currentEntries = [];
let renderedThreadId = '';
let lastPushedDisplay;
let pendingUserMessage = null;
let subscribedThreadId = '';
const streamViews = new Map();
const pendingCompletions = new Map();
let streamRenderTimer = null;
let draftId = crypto.randomUUID();
let promptRevision = 0;
let detachedWebDraftId;
let catalogRequest = null;
let catalogSelection = null;
let draftPermissionSelection = null;
let draftWorkspaceSelection = null;
let currentCwd = '';
let recentCwds = [];
let choosingWorkspace = false;
let questionGeneration = 0;
let questionsReady = false;
let refreshingQuestions = false;
let pageContextGeneration = 0;
let panelWindowId;
let panelWindowLoading = false;
let activePanelTabId = boundTabId;
let switchingScope = false;
let replacingPanel = false;
let cachedPanelRelease;
let preferredGlobalScope = globalPanel;
let scopePreferenceRevision = 0;
let scopeContinuation;
let acceptingScopeContinuation = true;
let pageContextChoiceChanged = false;

const questions = createQuestionPanel(document.getElementById('questions'), {
  respond: async (threadId, requestId, response) => {
    if (!transportReady || sessionSelect.value !== threadId || stoppingThreadId === threadId)
      throw new Error(t('reconnecting'));
    await client.request('chrome/questions/respond', { threadId, requestId, ...response });
    void refreshQuestions(threadId);
  },
  onError: showError,
});
const workspace = createWorkspacePicker(document.getElementById('workspace'), {
  anchor: attachButton,
  request: (method, params) => client.request(method, params),
  onSelected: selection => {
    currentCwd = selection.cwd;
    if (!sessionSelect.value) draftWorkspaceSelection = selection;
    updateComposerDisabledState();
    if (sessionSelect.value) void refreshAll(sessionSelect.value);
  },
  onBusyChange: busy => { choosingWorkspace = busy; updateComposerDisabledState(); },
  onError: showError,
});
const addMenu = createComposerAddMenu(attachButton, document.getElementById('addMenu'), {
  onAttach: () => fileInput.click(),
  prompt,
  onOpen: loadComposerCatalog,
  disabledReason: catalogCommandDisabledReason,
  onSelect: selectCatalogCommand,
  onRemove: () => {
    setCatalogSelection(null);
    updateComposerDisabledState();
  },
});

function catalogScope() {
  return JSON.stringify([draftId, sessionSelect.value, currentCwd]);
}

function canUseComposerCatalog() {
  const threadId = sessionSelect.value;
  return composerReady && transportReady && !sending && !preparingWebSend && !choosingWorkspace &&
    !pendingCompactions.has(threadId) &&
    !panelScopeLocked() && !decisionDialog.open && !approvalPending() && !questionPending() &&
    !webLaunchPanel?.inputAssociated() && detachedWebDraftId !== draftId &&
    !isCurrentThreadRunning(activeThreadId, threadId) && !(stoppingThreadId && stoppingThreadId === threadId) &&
    !pendingSubmissions.get(threadId)?.uncertain && !knownTurns.get(threadId)?.uncertain;
}

async function loadComposerCatalog() {
  if (!canUseComposerCatalog()) return;
  const threadId = sessionSelect.value;
  const scope = catalogScope();
  if (catalogRequest?.scope === scope && catalogRequest.loading) return;
  const request = { scope, loading: true, commands: [] };
  catalogRequest = request;
  addMenu.setCatalog([], 'loading');
  const isCurrent = () => catalogRequest === request && scope === catalogScope() && transportReady;
  try {
    const result = await client.request('chrome/composer/catalog', threadId ? { threadId } : {});
    if (!isCurrent()) return;
    if (!Array.isArray(result?.commands)) {
      addMenu.setCatalog([], 'error');
      return;
    }
    request.commands = result.commands;
    addMenu.setCatalog(request.commands, 'ready');
  } catch {
    if (isCurrent()) addMenu.setCatalog([], 'error');
  } finally {
    request.loading = false;
  }
}

const slashQuery = /^\/([^/\s]*)$/u;

function setCatalogSelection(command) {
  catalogSelection = command ? { command, scope: catalogScope() } : null;
  addMenu.setSelection(command);
}

function commandAcceptsBody(command) {
  return command.source === 'skill' || command.name === 'goal' ||
    (command.acceptsArgs ?? Boolean(command.args || command.argOptions?.length));
}

function isCompactCommand(command) {
  return command?.name === 'compact' && command.source !== 'skill';
}

function compactionDisabledReason(source) {
  const threadId = sessionSelect.value;
  if (!threadId || subscribedThreadId !== threadId) return t('composerCompactNeedsConversation');
  if (!canUseComposerCatalog()) return t('composerCompactUnavailable');
  if (pendingAttachments.length || attachmentReadsInFlight ||
      (source === 'menu' && (catalogSelection || prompt.value.trim()))) return t('composerCompactNeedsEmptyDraft');
}

function catalogCommandDisabledReason(command, source) {
  if (isCompactCommand(command)) return compactionDisabledReason(source);
  if (source === 'menu' && prompt.value.trim() && !commandAcceptsBody(command))
    return t('composerCommandNeedsEmptyDraft');
}

function selectCatalogCommand(command, source) {
  if (!canUseComposerCatalog() || catalogRequest?.scope !== catalogScope() ||
      !catalogRequest.commands.includes(command) || catalogCommandDisabledReason(command, source)) return;
  if (isCompactCommand(command) && source === 'menu') {
    void startCompaction('menu');
    return;
  }
  if (source === 'inline') {
    if (!slashQuery.test(prompt.value)) return;
    prompt.value = '';
    resizePrompt();
  }
  setCatalogSelection(command);
  addMenu.updateInline(null);
  updateComposerDisabledState();
}

function composeCatalogMessage(body, selection) {
  if (!selection) return body;
  const command = selection.command;
  if (command.source !== 'skill' && command.name === 'goal') {
    return body ? `/goal start ${body}` : null;
  }
  if (body && !commandAcceptsBody(command)) return null;
  if (!body && command.source !== 'skill' && /<[^>]+>/u.test(command.args ?? '')) return null;
  return body ? `/${command.name} ${body}` : `/${command.name}`;
}

function renderCompactionStatus() {
  const threadId = sessionSelect.value;
  const pending = pendingCompactions.get(threadId);
  const waiting = pending && (pending.status === 'unknown' || pending.polls >= maxCompactionPolls);
  const feedback = waiting ? { status: pending.status, key: 'composerCompactChecking' }
    : compactionFeedback?.threadId === threadId ? compactionFeedback : undefined;
  compactionStatusLine.classList.toggle('hidden', !feedback);
  if (feedback) compactionStatusLine.dataset.status = feedback.status;
  else delete compactionStatusLine.dataset.status;
  const text = feedback ? t(feedback.key) : '';
  if (compactionStatusLine.textContent !== text) compactionStatusLine.textContent = text;
}

function canCheckCompaction(operation) {
  return pendingCompactions.get(operation.threadId) === operation && !operation.starting &&
    transportReady && subscribedThreadId === operation.threadId && sessionSelect.value === operation.threadId;
}

function scheduleCompactionCheck(operation) {
  if (!canCheckCompaction(operation) || operation.timer !== undefined || operation.polls >= maxCompactionPolls) return;
  const delay = compactionPollDelays[operation.polls] ?? 60_000;
  operation.timer = setTimeout(() => {
    operation.timer = undefined;
    if (!canCheckCompaction(operation)) return;
    operation.polls += 1;
    void checkCompaction(operation);
  }, delay);
}

function acceptCompactionDraft(operation) {
  const submitted = operation.submitted;
  operation.submitted = undefined;
  if (!submitted || sessionSelect.value !== operation.threadId || submitted.scope !== catalogScope() ||
      promptRevision !== submitted.revision || prompt.value !== submitted.body || catalogSelection !== submitted.selection) return;
  prompt.value = '';
  setCatalogSelection(null);
  resizePrompt();
}

function applyCompactionReceipt(operation, receipt) {
  const { threadId, operationId } = operation;
  const status = receipt?.operationId === operationId ? receipt.status : 'unknown';
  if (status === 'pending') {
    acceptCompactionDraft(operation);
    operation.status = status;
    return;
  }
  if (!Object.hasOwn(compactionOutcomes, status)) {
    operation.status = 'unknown';
    return;
  }
  if (status === 'completed' || status === 'skipped' || status === 'aborted') acceptCompactionDraft(operation);
  clearTimeout(operation.timer);
  pendingCompactions.delete(threadId);
  if (sessionSelect.value === threadId) {
    compactionFeedback = { threadId, status, key: compactionOutcomes[status] };
    if (status === 'completed' || status === 'unconfirmed') void refreshCurrentHistory(threadId);
  }
}

async function checkCompaction(operation) {
  if (!canCheckCompaction(operation) || operation.checking) return;
  clearTimeout(operation.timer);
  operation.timer = undefined;
  operation.checking = true;
  const connection = compactionConnection;
  const checkedDraftId = draftId;
  const isCurrent = () => canCheckCompaction(operation) && connection === compactionConnection && draftId === checkedDraftId;
  try {
    const receipt = await client.request('chrome/thread/compaction/status', {
      threadId: operation.threadId, operationId: operation.operationId,
    });
    if (isCurrent()) applyCompactionReceipt(operation, receipt);
  } catch {
    if (isCurrent()) operation.status = 'unknown';
  } finally {
    operation.checking = false;
    scheduleCompactionCheck(operation);
    updateComposerDisabledState();
    updateActivity();
  }
}

async function startCompaction(source) {
  const disabledReason = compactionDisabledReason(source);
  if (disabledReason) {
    showError(disabledReason);
    return;
  }
  const threadId = sessionSelect.value;
  const operationId = crypto.randomUUID();
  const operation = {
    threadId, operationId, starting: true, status: 'pending', startedAt: Date.now(), polls: 0,
    submitted: source === 'menu' ? undefined : {
      scope: catalogScope(), revision: promptRevision, body: prompt.value, selection: catalogSelection,
    },
  };
  const connection = compactionConnection;
  pendingCompactions.set(threadId, operation);
  compactionFeedback = undefined;
  clearError();
  addMenu.updateInline(null);
  updateComposerDisabledState();
  updateActivity();
  try {
    const receipt = await client.request('chrome/thread/compact', { threadId, operationId });
    if (connection === compactionConnection && pendingCompactions.get(threadId) === operation)
      applyCompactionReceipt(operation, receipt);
    else operation.status = 'unknown';
  } catch (error) {
    const unsupported = error?.responseReceived === true && error.rpcCode === APP_SERVER_METHOD_NOT_FOUND;
    if ((unsupported || error?.requestSent === false) && pendingCompactions.get(threadId) === operation) {
      pendingCompactions.delete(threadId);
      if (sessionSelect.value === threadId) showError(unsupported ? t('composerCompactUnavailable') : error);
    } else operation.status = 'unknown';
  } finally {
    operation.starting = false;
    if (operation.status === 'unknown') void checkCompaction(operation);
    else scheduleCompactionCheck(operation);
    updateComposerDisabledState();
    updateActivity();
  }
}

function resizePrompt() {
  prompt.style.height = 'auto';
  prompt.style.height = `${Math.min(prompt.scrollHeight, 180)}px`;
}

function updateInlineCatalog() {
  const match = !catalogSelection && canUseComposerCatalog() ? slashQuery.exec(prompt.value) : null;
  addMenu.updateInline(match ? match[1] : null);
}

function clearQuestions() {
  questionGeneration += 1;
  questionsReady = false;
  refreshingQuestions = false;
  questions.clear();
  syncQuestionVisibility();
}

const approvalPending = () => !approvalRoot.classList.contains('hidden');
const questionPending = () => (questionsReady || refreshingQuestions) && questions.hasPending;

function syncQuestionVisibility() {
  void webLaunchPanel?.publishState();
  const hasApproval = approvalPending();
  const hasQuestion = questionPending();
  const showConnection = !webConnectionCard.classList.contains('hidden') && !hasQuestion;
  if (hasApproval || hasQuestion || showConnection) {
    addMenu.close();
    addMenu.updateInline(null);
    webLaunchPanel?.closeContext?.();
  }
  if (!hasApproval && !showConnection) {
    if (decisionDialog.open) decisionDialog.close();
    questions.setSuspended(!questionsReady);
    return;
  }
  questions.setSuspended(true);
  const section = hasApproval ? approvalRoot : webConnectionCard;
  decisionDialog.dataset.owner = hasApproval ? 'approval' : 'website';
  decisionDialog.setAttribute('aria-label', t(hasApproval ? 'approvalRegion' : 'webConnectionTitle'));
  const opening = !decisionDialog.open;
  if (opening) {
    conversationPicker.close();
    decisionDialog.showModal();
  }
  if (opening || !section.contains(document.activeElement)) section.focus({ preventScroll: true });
}

async function refreshQuestions(threadId) {
  const generation = ++questionGeneration;
  questionsReady = false;
  refreshingQuestions = Boolean(threadId && stoppingThreadId !== threadId);
  if (!refreshingQuestions) questions.clear();
  syncQuestionVisibility();
  if (!refreshingQuestions) return;
  try {
    const result = await client.request('chrome/questions/list', { threadId });
    if (generation === questionGeneration && threadId === sessionSelect.value && stoppingThreadId !== threadId) {
      questions.setQuestions(threadId, result.questions);
      questionsReady = true;
    }
  } catch (error) {
    if (generation === questionGeneration && threadId === sessionSelect.value && transportReady)
      showError(error);
  } finally {
    if (generation === questionGeneration) {
      refreshingQuestions = false;
      syncQuestionVisibility();
    }
  }
}

const decisionObserver = new MutationObserver(syncQuestionVisibility);
decisionObserver.observe(approvalRoot, { childList: true, attributes: true, attributeFilter: ['class'] });
decisionObserver.observe(webConnectionCard, { attributes: true, attributeFilter: ['class'] });
// Dismissing the browser dialog must not silently resolve an authorization request.
decisionDialog.addEventListener('cancel', event => event.preventDefault());

function streamView(threadId) {
  if (!streamViews.has(threadId)) {
    // Keep only a bounded set of temporary UI projections.
    if (streamViews.size >= 8) {
      const oldest = streamViews.keys().next().value;
      streamViews.delete(oldest);
      pendingCompletions.delete(oldest);
    }
    streamViews.set(threadId, new ChromeExtensionStream(threadId));
  }
  return streamViews.get(threadId);
}

function projectThreadMessages(thread, threadId = thread.id) {
  return messagesFromThread(thread, {
    protectTrailingTurn: Boolean(
      pendingSubmissions.has(threadId) ||
      knownTurns.has(threadId) ||
      (threadId && activeThreadId === threadId) ||
      (threadId && stoppingThreadId === threadId) ||
      (sending && sessionSelect.value === threadId) ||
      thread.status?.type === 'active',
    ),
  });
}

function renderDisplayHistory(display) {
  if (!display || typeof display.id !== 'string' || !Array.isArray(display.turns)) return;
  const thread = display;
  const view = streamView(thread.id);
  view.setHistory(thread);
  renderThreadMessages(projectThreadMessages(view.project()), thread.id);
  updateActivity();
}

const MAX_ATTACHMENT_COUNT = 5;
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const MAX_MODEL_PAGES = 32;
const approvals = createApprovalPanel(approvalRoot, {
  isCurrent: request => {
    const { threadId, turnId } = request.params ?? {};
    const pending = pendingSubmissions.get(threadId);
    const known = knownTurns.get(threadId);
    return (threadId === sessionSelect.value || (sending && threadId === submissionScopeThreadId)) &&
      stoppingThreadId !== threadId &&
      !pending?.uncertain && !known?.uncertain &&
      (pending?.clientTurnId || known?.id) === turnId &&
      !settledTurns.has(`${threadId}/${turnId}`);
  },
});

const client = new AppServerClient((method, params) => {
  if (method === 'chrome/thread/workspace/changed' && params?.threadId === sessionSelect.value)
    void refreshAll(params.threadId);
  if (method === 'chrome/questions/changed' && params?.threadId === sessionSelect.value)
    void refreshQuestions(params.threadId);
  // Standard item notifications serve the protocol's core history. This rich
  // viewer consumes its explicit browser lane once, without appending both.
  if (method === 'chrome/thread/stream') {
    if (typeof params?.threadId !== 'string' || !params.threadId) return;
    if (params.turnId && settledTurns.has(`${params.threadId}/${params.turnId}`)) return;
    const known = knownTurns.get(params.threadId);
    if (params.retryAttempt > 0 && (!known || known.id !== params.turnId || known.uncertain)) return;
    if (!streamView(params.threadId).accept(params)) return;
    if (known && params.retryAttempt > (known.retryAttempt ?? 0)) {
      knownTurns.set(params.threadId, { ...known, nativeRunId: params.event.runId,
        retryAttempt: params.retryAttempt, retryWaiting: false });
    }
    if (params.threadId !== sessionSelect.value) return;
    if (streamRenderTimer === null) {
      streamRenderTimer = setTimeout(() => {
        streamRenderTimer = null;
        const threadId = sessionSelect.value;
        if (threadId)
          renderThreadMessages(projectThreadMessages(streamView(threadId).project()), threadId);
      }, 40);
    }
  }
  if (method === 'connection/closed' || method === 'connection/failed') {
    compactionConnection += 1;
    for (const operation of pendingCompactions.values()) {
      clearTimeout(operation.timer);
      operation.timer = undefined;
    }
    clearQuestions();
    workspace.invalidate();
    draftWorkspaceSelection = null;
    approvals.cancelAll();
    browserActions.releaseAll();
    refreshGeneration += 1;
    subscribedThreadId = '';
    lastPushedDisplay = undefined;
    transportReady = false;
    setComposerReady(false);
    errorLine.textContent = method === 'connection/closed'
      ? withSidePanelConnectionVersions(t('reconnecting'))
      : sidePanelConnectionError(params?.code);
    errorLine.classList.remove('hidden');
    updateActivity();
  }
  if (method === 'connection/reconnected') {
    // Completion may have happened while disconnected. Rehydrate from Gateway
    // rather than carrying an old running turn into the next run.
    void refreshAll(sessionSelect.value);
  }
  if (method === 'turn/started' && params?.threadId === sessionSelect.value) {
    if (settledTurns.has(`${params.threadId}/${params?.turn?.id}`)) return;
    const pending = pendingSubmissions.get(params.threadId);
    if (pending && pending.clientTurnId !== params?.turn?.id) return;
    if (pending?.uncertain || knownTurns.get(params.threadId)?.uncertain) clearError();
    if (pending) {
      pendingSubmissions.delete(params.threadId);
      clearAttachments();
    }
    setRunningTurn(params.threadId, params?.turn?.id, undefined, true);
  }
  if (method === 'chrome/thread/updated' && params?.threadId === sessionSelect.value) {
    const expectedTurnId =
      pendingSubmissions.get(params.threadId)?.clientTurnId || knownTurns.get(params.threadId)?.id;
    const settled = applyTurnObservation(params.threadId, params.activeTurn, expectedTurnId);
    if (params.display?.id === params.threadId && Array.isArray(params.display.turns)) {
      lastPushedDisplay = params.display;
      renderDisplayHistory(params.display);
    }
    if (settled || params.historyChanged === true) void refreshCurrentHistory(params.threadId);
    const operation = pendingCompactions.get(params.threadId);
    if (params.historyChanged === true && operation && operation.polls >= maxCompactionPolls) {
      void checkCompaction(operation);
    }
  }
  if (method === 'turn/completed') {
    if (!isSettledTurnNotification(params)) return;
    const expectedId =
      knownTurns.get(params.threadId)?.id ||
      pendingSubmissions.get(params.threadId)?.clientTurnId;
    if (!expectedId || expectedId !== params.turn.id) {
      approvals.cancelTurn(params.threadId, params.turn.id);
      return;
    }
    recordTurnCompletion(params.threadId, params.turn);
    if (params.threadId === sessionSelect.value) void refreshCurrentHistory(params.threadId);
  }
}, {
  requestHandler: (request, options) => request.method === BROWSER_ACTION_REQUEST
    ? browserActions.request(request.params, options.signal)
    : approvals.request(request, options),
});

function rememberSettledTurn(threadId, turnId) {
  browserActions.releaseTurn(threadId, turnId);
  settledTurns.add(`${threadId}/${turnId}`);
  if (settledTurns.size > 48) settledTurns.delete(settledTurns.values().next().value);
}

function recordTurnCompletion(threadId, turn) {
  const known = knownTurns.get(threadId);
  const nativeRunId = turn.nativeRunId ?? (known?.id === turn.id ? known.nativeRunId : undefined);
  approvals.cancelTurn(threadId, turn.id);
  pendingSubmissions.delete(threadId);
  knownTurns.delete(threadId);
  rememberSettledTurn(threadId, turn.id);
  pendingCompletions.set(threadId, turn);
  if (stoppingThreadId === threadId) stoppingThreadId = '';
  const selected = threadId === sessionSelect.value;
  const view = streamViews.get(threadId);
  if (turn.status === 'failed') view?.markFailed(nativeRunId);
  if (!selected || turn.status === 'interrupted') view?.finish(true);
  if (selected) {
    setRunningTurn('', '');
    if (view && (turn.status === 'interrupted' || turn.status === 'failed'))
      renderThreadMessages(projectThreadMessages(view.project()), threadId);
    if (turn.status === 'failed' && turn.error?.message) showError(turn.error.message);
  }
}

function setRunningTurn(threadId, turnId, nativeRunId, confirmed = false, retry = {}) {
  activeThreadId = typeof threadId === 'string' ? threadId : '';
  activeTurnId = typeof turnId === 'string' ? turnId : '';
  if (activeThreadId && activeTurnId) {
    const previous = knownTurns.get(activeThreadId);
    knownTurns.set(activeThreadId, {
      id: activeTurnId,
      nativeRunId:
        nativeRunId || (previous?.id === activeTurnId ? previous.nativeRunId : undefined),
      retryAttempt: retry.retryAttempt ?? (previous?.id === activeTurnId ? previous.retryAttempt : undefined),
      retryWaiting: retry.retryWaiting ?? (previous?.id === activeTurnId && previous.retryWaiting === true),
      uncertain: !confirmed && previous?.id === activeTurnId && previous.uncertain === true,
      startedAt: previous?.id === activeTurnId ? previous.startedAt : Date.now(),
    });
    const known = knownTurns.get(activeThreadId);
    if (known.nativeRunId && !known.uncertain) {
      const view = streamView(activeThreadId);
      if (view.bindRun(known.nativeRunId, known.startedAt, known.retryAttempt) && activeThreadId === sessionSelect.value) {
        renderThreadMessages(projectThreadMessages(view.project()), activeThreadId);
      }
    }
  }
  updateComposerDisabledState();
  updateActivity();
}

function selectedWebAction() {
  const threadId = sessionSelect.value;
  return webLaunchPanel?.composerAction(threadId, activeThreadId === threadId ? activeTurnId : '');
}

function updateActivity() {
  const threadId = sessionSelect.value;
  const compaction = pendingCompactions.get(threadId);
  if (compaction) {
    activityView.render(null, {
      stage: !transportReady || compaction.status === 'unknown' ? 'checking' : 'compacting',
      startedAt: compaction.startedAt,
    });
    return;
  }
  if (pendingCompletions.has(threadId) && !knownTurns.has(threadId)) {
    activityView.render(null);
    return;
  }
  const activity = streamViews.get(threadId)?.project().activity ?? null;
  const webActivity = webLaunchPanel?.activity(threadId, activeThreadId === threadId ? activeTurnId : '');
  let fallback = null;
  if (webActivity) fallback = webActivity;
  else if (pendingSubmissions.get(threadId)?.uncertain)
    fallback = { stage: 'checking', startedAt: pendingSubmissions.get(threadId).startedAt };
  else if (knownTurns.get(threadId)?.uncertain)
    fallback = { stage: 'checking', startedAt: knownTurns.get(threadId).startedAt };
  else if (stoppingThreadId === threadId && threadId) fallback = { stage: 'stopping' };
  else if (knownTurns.get(threadId)?.retryWaiting)
    fallback = { stage: 'continuingAfterError', startedAt: knownTurns.get(threadId).startedAt };
  else if (sending && !activeThreadId) fallback = { stage: 'sending', startedAt: sendingStartedAt };
  else if (isCurrentThreadRunning(activeThreadId, threadId) && !activity)
    fallback = { stage: 'starting' };
  if (!transportReady && (activity || fallback)) fallback = { ...fallback, stage: 'checking' };
  activityView.render(knownTurns.get(threadId)?.retryWaiting ? null : activity, fallback);
}

function updateComposerDisabledState() {
  const currentThreadRunning = isCurrentThreadRunning(activeThreadId, sessionSelect.value);
  const scopeLocked = panelScopeLocked();
  const compaction = pendingCompactions.get(sessionSelect.value);
  const inputLocked = sending || scopeLocked || Boolean(compaction);
  const pending =
    pendingSubmissions.get(sessionSelect.value)?.uncertain === true ||
    knownTurns.get(sessionSelect.value)?.uncertain === true;
  sessionSelect.disabled = sending || scopeLocked || choosingWorkspace || compaction?.starting === true;
  conversationPicker.syncSelection();
  prompt.readOnly = scopeLocked;
  const externalInput = webLaunchPanel?.inputAssociated() === true;
  const webAction = selectedWebAction();
  const stopping = webAction ? webAction.type === 'stop' : currentThreadRunning;
  send.classList.toggle('stop', stopping);
  send.title = t(stopping ? 'stop' : 'send');
  send.setAttribute('aria-label', send.title);
  workspace.update({
    threadId: sessionSelect.value, draftId, cwd: currentCwd, recentCwds,
    disabled: !composerReady || !transportReady || inputLocked || pending || externalInput ||
      currentThreadRunning || Boolean(stoppingThreadId && stoppingThreadId === sessionSelect.value),
  });
  attachButton.disabled = externalInput || inputLocked || pending || attachmentReadsInFlight > 0;
  const scope = catalogScope();
  if (catalogRequest && (catalogRequest.scope !== scope || !transportReady)) {
    catalogRequest = null;
    addMenu.updateInline(null);
    addMenu.setCatalog([], 'idle');
  }
  if (catalogSelection && (catalogSelection.scope !== scope || externalInput)) setCatalogSelection(null);
  const catalogEnabled = canUseComposerCatalog();
  addMenu.update({ catalogEnabled });
  fileInput.disabled = externalInput || inputLocked || pending || attachmentReadsInFlight > 0;
  includePage.disabled = externalInput || inputLocked || pending;
  permissionSelect.disabled = !composerReady || inputLocked || pending;
  modelSelect.disabled = !composerReady || inputLocked || pending;
  const draftMessage = composeCatalogMessage(prompt.value.trim(), catalogSelection);
  send.disabled = scopeLocked || Boolean(compaction) || (webAction ? webAction.disabled : (
    preparingWebSend ||
    choosingWorkspace ||
    sending ||
    !transportReady ||
    pending ||
    (currentThreadRunning && !activeTurnId) ||
    (stoppingThreadId === sessionSelect.value && Boolean(stoppingThreadId)) ||
    attachmentReadsInFlight > 0 ||
    (!currentThreadRunning && (!composerReady || (catalogSelection && !catalogEnabled) || draftMessage === null ||
      (!draftMessage && pendingAttachments.length === 0)))
  ));
  renderCompactionStatus();
  void webLaunchPanel?.publishState();
}

function setComposerReady(ready) {
  composerReady = ready;
  updateComposerDisabledState();
  webLaunchPanel?.ready();
}

function showError(error) {
  if (error?.messageKey === 'composerGoalObjectiveTooLong') {
    errorLine.textContent = t('composerGoalObjectiveTooLong');
  } else {
    errorLine.textContent = ['discovery', 'socket', 'initialize'].includes(error?.stage)
      ? sidePanelConnectionError(error.code)
      : error instanceof Error ? error.message : String(error);
  }
  errorLine.classList.remove('hidden');
}

function clearError() {
  errorLine.textContent = '';
  errorLine.classList.add('hidden');
}

function renderMessages(entries) {
  messageRenderer.render(entries, sessionSelect.value);
}

function renderThreadMessages(entries, threadId = sessionSelect.value) {
  if (threadId !== sessionSelect.value) return;
  renderedThreadId = threadId;
  currentEntries = entries;
  renderMessages(pendingUserMessage?.threadId === threadId
    ? [...entries, pendingUserMessage.entry]
    : entries);
  updateActivity();
}

function renderSelectedThread() {
  const threadId = sessionSelect.value;
  if (renderedThreadId === threadId) return;
  const view = streamViews.get(threadId);
  renderThreadMessages(view ? projectThreadMessages(view.project()) : [], threadId);
}

function showPendingUserMessage(threadId, text, rawMessage, timestampMs) {
  pendingUserMessage = {
    threadId,
    entry: { role: 'user', text, rawMessage, display: { timestampMs } },
  };
  renderThreadMessages(currentEntries, threadId);
}

function clearPendingUserMessage() {
  pendingUserMessage = null;
  renderMessages(currentEntries);
}

function updateSessionDirectory(next) {
  sessionDirectory = next;
  conversationPicker.update(next);
  return next;
}

async function readSessionPage({ entries, nextCursor, cursors, selected }, selectedThreadId) {
  const result = await client.request('thread/list', {
    sortKey: 'updated_at',
    chrome: { excludePendingFirstSend: true, ...(selectedThreadId ? { selectedThreadId } : {}) },
    ...(nextCursor ? { cursor: nextCursor } : {}),
  });
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  for (const entry of result.data ?? []) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  const cursor = typeof result.nextCursor === 'string' && !cursors.has(result.nextCursor)
    ? result.nextCursor || null : null;
  return {
    entries: [...byId.values()],
    selected: selected && !byId.has(selected.id) ? selected : null,
    lookup: result.chrome?.selectedThread,
    nextCursor: cursor,
    cursors: cursor ? new Set(cursors).add(cursor) : cursors,
    loading: false,
    error: null,
  };
}

function sessionOption(id, label) {
  const option = document.createElement('option');
  option.value = id;
  option.textContent = label;
  return option;
}

async function loadMoreSessions() {
  const previous = sessionDirectory;
  if (previous.loading || !previous.nextCursor) return;
  const pending = updateSessionDirectory({ ...previous, loading: true, error: null });
  try {
    const page = await readSessionPage(previous);
    if (sessionDirectory !== pending) return;
    const knownIds = new Set(previous.entries.map(entry => entry.id));
    if (previous.selected) knownIds.add(previous.selected.id);
    for (const entry of page.entries) {
      if (!knownIds.has(entry.id)) sessionSelect.append(sessionOption(entry.id, conversationTitle(entry)));
    }
    updateSessionDirectory(page);
  } catch {
    if (sessionDirectory === pending) updateSessionDirectory({ ...previous, loading: false, error: 'more' });
  }
}

async function refreshSessions(preferredSessionId, generation) {
  const previous = sessionDirectory;
  const pending = updateSessionDirectory({ ...previous, loading: true, error: null });
  let page;
  let current;
  let selectedThread;
  let draftOption;
  try {
    const firstPage = { entries: [], selected: null, nextCursor: null, cursors: new Set() };
    const requestedSelection = preferredSessionId ?? (sessionSelect.value || scopeContinuation?.selection);
    page = await readSessionPage(firstPage, requestedSelection);
    if (generation !== refreshGeneration) return false;
    const continuation = scopeContinuation && !hasPanelWorkToKeep() ? scopeContinuation : undefined;
    scopeContinuation = undefined;
    acceptingScopeContinuation = false;
    current = preferredSessionId ?? (sessionSelect.value || continuation?.selection || '');
    if (continuation && !pageContextChoiceChanged) includePage.checked = continuation.includePage === true;
    draftOption = sessionSelect.querySelector('option[hidden]');
    selectedThread = page.entries.find(entry => entry.id === current);
    if (current && !selectedThread && draftOption?.value !== current) {
      // A scope handoff can arrive during the original directory request.
      if (current !== requestedSelection) {
        page = await readSessionPage(firstPage, current);
        if (generation !== refreshGeneration) return false;
        selectedThread = page.entries.find(entry => entry.id === current);
      }
      if (!selectedThread) {
        const lookup = page.lookup === undefined && page.nextCursor
          // Previous hosts omit the optional lookup. Resume still checks the cached choice's exact ID.
          ? [previous.selected, ...previous.entries].find(entry => entry?.id === current)
          : page.lookup;
        if (lookup?.id === current) {
          page.selected = lookup;
          selectedThread = lookup;
        }
      }
    }
  } catch (error) {
    if (sessionDirectory === pending) updateSessionDirectory({ ...previous, loading: false, error: 'refresh' });
    throw error;
  } finally {
    if (generation !== refreshGeneration && sessionDirectory === pending)
      updateSessionDirectory({ ...previous, loading: false });
  }
  const previousSelection = sessionSelect.value;
  const keepDraft = !selectedThread && draftOption?.value === current;
  sessionSelect.options.length = 0;
  sessionSelect.append(sessionOption('', t('newChat')));
  for (const entry of page.entries) sessionSelect.append(sessionOption(entry.id, conversationTitle(entry)));
  if (page.selected) sessionSelect.append(sessionOption(page.selected.id, conversationTitle(page.selected)));
  if (keepDraft) sessionSelect.append(draftOption);
  sessionSelect.value = selectedThread || keepDraft ? current : '';
  conversationPicker.syncSelection();
  updateSessionDirectory(page);
  renderSelectedThread();
  if (previousSelection !== sessionSelect.value) {
    draftPermissionSelection = null;
    approvals.cancelAll();
    clearQuestions();
  }
  webLaunchPanel?.updateSelection();
  if (selectedThread?.status?.type === 'active' && !pendingCompletions.has(selectedThread.id)) {
    setRunningTurn(
      selectedThread.id,
      knownTurns.get(selectedThread.id)?.id ||
        (activeThreadId === selectedThread.id ? activeTurnId : ''),
      knownTurns.get(selectedThread.id)?.nativeRunId,
    );
  } else if (knownTurns.has(sessionSelect.value)) {
    const known = knownTurns.get(sessionSelect.value);
    setRunningTurn(sessionSelect.value, known.id, known.nativeRunId);
  } else if (activeThreadId !== sessionSelect.value || !activeTurnId) {
    setRunningTurn('', '');
  }
  return true;
}

async function readModelCatalog(generation) {
  const entries = [];
  const cursors = new Set();
  let cursor;
  for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
    const result = await client.request('model/list', { limit: 200, ...(cursor ? { cursor } : {}) });
    if (generation !== refreshGeneration) return [];
    if (!Array.isArray(result.data) || result.data.length > 200)
      throw new Error(t('modelCatalogUnavailable'));
    entries.push(...result.data);
    if (result.nextCursor == null) return entries;
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || cursors.has(result.nextCursor))
      throw new Error(t('modelCatalogUnavailable'));
    cursor = result.nextCursor;
    cursors.add(cursor);
  }
  throw new Error(t('modelCatalogUnavailable'));
}

async function refreshComposerOptions(threadId, generation) {
  // The browser capability completes the existing host preparation before the
  // standard catalog performs its read-only access to the connected runtime.
  const localCompaction = pendingCompactions.get(threadId);
  const result = await client.request('chrome/composer/options', { ...(threadId ? { threadId } : {}) });
  if (generation !== refreshGeneration || sessionSelect.value !== threadId) return;
  currentCwd = (!threadId && draftWorkspaceSelection?.cwd) || result.cwd || '';
  recentCwds = result.recentCwds ?? [];
  const models = await readModelCatalog(generation);
  if (generation !== refreshGeneration || sessionSelect.value !== threadId) return;
  const pending = result.pendingCompaction;
  if (threadId && !localCompaction && !pendingCompactions.has(threadId) &&
      typeof pending?.operationId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(pending.operationId) &&
      (pending.status === 'pending' || pending.status === 'unknown')) {
    pendingCompactions.set(threadId, {
      threadId, operationId: pending.operationId, status: pending.status, startedAt: Date.now(), polls: 0,
    });
    compactionFeedback = undefined;
  }
  permissionSelect.value = webLaunchPanel?.inputAssociated()
    ? permissionSelect.value || 'ask'
    : (selectedDraftPermission(threadId) ?? result.permissionMode ?? 'full');
  lastPermissionMode = permissionSelect.value;
  const localModel = webLaunchPanel?.inputAssociated() ? modelSelect.value : '';
  modelSelect.replaceChildren();
  if (!result.modelRef) {
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = t(models.length ? 'selectModel' : 'defaultModel');
    placeholder.disabled = models.length > 0;
    modelSelect.append(placeholder);
  }
  const providerGroups = new Map();
  for (const entry of models) {
    const [provider] = entry.id.split('/', 1);
    const prefix = `${provider}/`;
    let group = providerGroups.get(provider);
    if (!group) {
      group = document.createElement('optgroup');
      group.label = provider;
      providerGroups.set(provider, group);
      modelSelect.append(group);
    }

    const option = document.createElement('option');
    const label = entry.displayName || entry.id;
    option.value = entry.id;
    option.textContent = label.startsWith(prefix) ? label.slice(prefix.length) : label;
    option.title = entry.id;
    group.append(option);
  }
  modelSelect.value =
    localModel && models.some(entry => entry.id === localModel)
      ? localModel
      : (result.modelRef ?? '');
  modelSelect.title = modelSelect.selectedOptions[0]?.textContent || '';
}

function selectedDraftPermission(threadId) {
  return draftPermissionSelection?.threadId === threadId && draftPermissionSelection.draftId === draftId
    ? draftPermissionSelection.mode
    : undefined;
}

function unsubscribeThread(threadId) {
  browserActions.releaseThread(threadId);
  void client.request('thread/unsubscribe', { threadId }).catch(() => {});
}

async function refreshMessages(threadId, generation) {
  if (!threadId) {
    const previousThreadId = subscribedThreadId;
    subscribedThreadId = '';
    if (previousThreadId) unsubscribeThread(previousThreadId);
    if (generation === refreshGeneration && sessionSelect.value === threadId) {
      renderThreadMessages([], threadId);
    }
    return;
  }
  const expectedTurnId =
    pendingSubmissions.get(threadId)?.clientTurnId ||
    knownTurns.get(threadId)?.id ||
    (activeThreadId === threadId ? activeTurnId : '');
  const displayBeforeRead = lastPushedDisplay;
  const result = await client.request('thread/resume', {
    excludeTurns: true,
    threadId,
    chrome: { includeDisplay: true, ...(expectedTurnId ? { turnId: expectedTurnId } : {}) },
  });
  if (generation !== refreshGeneration || sessionSelect.value !== threadId) {
    if (sessionSelect.value !== threadId && subscribedThreadId !== threadId) unsubscribeThread(threadId);
    return;
  }
  const previousThreadId = subscribedThreadId;
  subscribedThreadId = threadId;
  void refreshQuestions(threadId);
  if (previousThreadId && previousThreadId !== threadId) unsubscribeThread(previousThreadId);
  const observation = result.thread?.chrome?.activeTurn;
  const observedTurnId = pendingSubmissions.get(threadId)?.clientTurnId ||
    knownTurns.get(threadId)?.id || expectedTurnId;
  const previousCompletion = pendingCompletions.get(threadId);
  const nextRun = previousCompletion && observation?.status === 'inProgress' &&
    observation.id && observation.id !== previousCompletion.id &&
    (!observedTurnId || observation.id === observedTurnId) &&
    !settledTurns.has(`${threadId}/${observation.id}`);
  // Reconcile the previous run before the snapshot can bind its successor.
  if (!nextRun) applyTurnObservation(threadId, observation, observedTurnId);
  const completed = pendingCompletions.get(threadId);
  pendingCompletions.delete(threadId);
  const currentTurnId = knownTurns.get(threadId)?.id || pendingSubmissions.get(threadId)?.clientTurnId;
  // A pushed display observed during the read must survive a late resume
  // response. Still reconcile the response's exact turn and subscription.
  const display = lastPushedDisplay !== displayBeforeRead && lastPushedDisplay?.id === threadId
    ? lastPushedDisplay
    : chromeDisplayThread(result.thread);
  if (completed && (!currentTurnId || currentTurnId === completed.id)) {
    const view = streamView(threadId);
    if (completed.status === 'failed') view.markFailed(completed.nativeRunId);
    view.setHistory(display, true);
    if (completed.status === 'completed' && !nextRun) view.finishCompleted(completed.id);
    else view.finish(!nextRun);
    renderThreadMessages(projectThreadMessages(view.project()), threadId);
    const message = completed.error?.message;
    if (message) {
      if (shouldShowTurnError(threadId, sessionSelect.value, true, display, message)) showError(message);
      else if (errorLine.textContent === message) clearError();
    }
  } else {
    renderDisplayHistory(display);
  }
  if (nextRun) applyTurnObservation(threadId, observation, observedTurnId);
}

function applyTurnObservation(threadId, observation, expectedTurnId) {
  if (observation?.id && (!expectedTurnId || observation.id === expectedTurnId)) {
    if (settledTurns.has(`${threadId}/${observation.id}`)) {
      // A stale thread-list status cannot override the already observed terminal.
      if (activeThreadId === threadId && (!activeTurnId || activeTurnId === observation.id)) setRunningTurn('', '');
      return false;
    }
    if (observation.executionSettled === true) {
      recordTurnCompletion(threadId, observation);
      return true;
    } else if (observation.status === 'inProgress') {
      if (pendingSubmissions.has(threadId)) clearAttachments();
      pendingSubmissions.delete(threadId);
      setRunningTurn(threadId, observation.id, observation.nativeRunId, true, {
        retryAttempt: observation.retryAttempt,
        retryWaiting: observation.retryWaiting === true,
      });
    } else if (observation.status === 'unknown') {
      const previous = knownTurns.get(threadId);
      knownTurns.set(threadId, {
        id: observation.id,
        nativeRunId: observation.nativeRunId,
        retryAttempt: observation.retryAttempt,
        uncertain: true,
        startedAt: previous?.id === observation.id ? previous.startedAt : Date.now(),
      });
      updateComposerDisabledState();
      updateActivity();
    }
  }
  return false;
}

function pendingTurnFailure(threadId) {
  if (threadId !== sessionSelect.value) return undefined;
  const completion = pendingCompletions.get(threadId);
  return completion?.status === 'failed' ? completion.error?.message : undefined;
}

function showUncertainTurn(threadId) {
  if (pendingSubmissions.get(threadId)?.uncertain) showError(t('unknownSend'));
  else if (knownTurns.get(threadId)?.uncertain) showError(t('unknownExecution'));
}

async function refreshCurrentHistory(threadId) {
  if (threadId !== sessionSelect.value) return;
  // During a full refresh its replacement must also finish preparing the
  // composer. A pre-terminal read must not consume a newly observed completion.
  if (!transportReady || !composerReady || subscribedThreadId !== threadId) {
    await refreshAll(threadId);
    return;
  }
  const generation = ++refreshGeneration;
  if (errorLine.textContent !== pendingTurnFailure(threadId)) clearError();
  try {
    await refreshMessages(threadId, generation);
    if (generation === refreshGeneration && threadId === sessionSelect.value)
      showUncertainTurn(threadId);
  } catch (error) {
    if (generation === refreshGeneration && threadId === sessionSelect.value)
      showError(pendingTurnFailure(threadId) ?? error);
  }
}

async function refreshAll(preferredSessionId) {
  const generation = ++refreshGeneration;
  setComposerReady(false);
  renderSelectedThread();
  const currentTurnFailure = () => pendingTurnFailure(preferredSessionId ?? sessionSelect.value);
  if (errorLine.textContent !== currentTurnFailure()) clearError();
  try {
    if (!(await refreshSessions(preferredSessionId, generation))) return false;
    const threadId = sessionSelect.value;
    if (threadId && subscribedThreadId !== threadId) {
      // Composer options can project a retained compaction only for a subscribed thread.
      await refreshMessages(threadId, generation);
      if (generation !== refreshGeneration || sessionSelect.value !== threadId) return false;
      await refreshComposerOptions(threadId, generation);
    } else {
      await Promise.all([refreshMessages(threadId, generation), refreshComposerOptions(threadId, generation)]);
    }
    if (generation === refreshGeneration && sessionSelect.value === threadId) {
      transportReady = true;
      setComposerReady(true);
      showUncertainTurn(threadId);
      updateActivity();
      const operation = pendingCompactions.get(threadId);
      if (operation) void checkCompaction(operation);
      return true;
    }
  } catch (error) {
    if (generation === refreshGeneration) showError(currentTurnFailure() ?? error);
  }
  return false;
}

function clearAttachments() {
  attachmentDraftGeneration += 1;
  pendingAttachments = [];
  renderAttachments();
}

function renderAttachments() {
  attachmentList.replaceChildren();
  attachmentList.classList.toggle('hidden', pendingAttachments.length === 0);
  pendingAttachments.forEach((attachment, index) => {
    const chip = document.createElement('span');
    chip.className = 'attachment-chip';
    const name = document.createElement('span');
    name.className = 'attachment-name';
    name.textContent = attachment.name;
    name.title = attachment.name;
    const remove = document.createElement('button');
    remove.className = 'attachment-remove';
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = t('removeAttachment', { name: attachment.name });
    remove.setAttribute('aria-label', remove.title);
    remove.addEventListener('click', () => {
      pendingAttachments.splice(index, 1);
      renderAttachments();
    });
    chip.append(name, remove);
    attachmentList.append(chip);
  });
}

function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function addAttachments(files) {
  if (webLaunchPanel?.inputAssociated()) return;
  clearError();
  const draftGeneration = attachmentDraftGeneration;
  const selected = [...files];
  if (pendingAttachments.length + selected.length > MAX_ATTACHMENT_COUNT) {
    showError(t('attachmentCount', { count: MAX_ATTACHMENT_COUNT }));
    return;
  }
  const existingBytes = pendingAttachments.reduce((total, item) => total + item.size, 0);
  const selectedBytes = selected.reduce((total, file) => total + file.size, 0);
  if (existingBytes + selectedBytes > MAX_ATTACHMENT_BYTES) {
    showError(t('attachmentSize'));
    return;
  }
  attachmentReadsInFlight += 1;
  updateComposerDisabledState();
  try {
    const next = await Promise.all(
      selected.map(async file => ({
        base64Data: bytesToBase64(await file.arrayBuffer()),
        mimeType: file.type || 'application/octet-stream',
        name: file.name,
        size: file.size,
      })),
    );
    if (draftGeneration !== attachmentDraftGeneration) return;
    if (pendingAttachments.length + next.length > MAX_ATTACHMENT_COUNT) {
      showError(t('attachmentCount', { count: MAX_ATTACHMENT_COUNT }));
      return;
    }
    if (
      pendingAttachments.reduce((total, item) => total + item.size, 0) + selectedBytes >
      MAX_ATTACHMENT_BYTES
    ) {
      showError(t('attachmentSize'));
      return;
    }
    pendingAttachments.push(...next);
    renderAttachments();
  } finally {
    attachmentReadsInFlight -= 1;
    updateComposerDisabledState();
  }
}

function invalidatePageContext(tabId) {
  if (tabId === activePanelTabId) pageContextGeneration += 1;
}

function onPageTabUpdated(tabId, change) {
  if (change.status === 'loading' || typeof change.url === 'string') invalidatePageContext(tabId);
}

async function readPageTab(generation, previousTab) {
  if (generation !== pageContextGeneration || activePanelTabId === null ||
      (panelWindowId === undefined && (globalPanel || panelWindowLoading))) return undefined;
  try {
    const tab = boundTabId !== null
      ? await contextTabs.get(boundTabId)
      : (await contextTabs.query({ active: true, windowId: panelWindowId }))[0];
    if (
      generation === pageContextGeneration &&
      tab?.id === activePanelTabId &&
      (boundTabId !== null || tab.windowId === panelWindowId) &&
      !tab.pendingUrl &&
      (!previousTab ||
        (tab.id === previousTab.id && tab.windowId === previousTab.windowId &&
          (!previousTab.url || tab.url === previousTab.url)))
    ) {
      return tab;
    }
  } catch {
    // The tab may have closed before optional context could be collected.
  }
  return undefined;
}

async function collectPageContext(generation) {
  const tab = await readPageTab(generation);
  if (!tab) return undefined;
  let snapshot;
  let documentId;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        title: document.title,
        url: globalThis.location.href,
        selectedText: globalThis.getSelection?.()?.toString() ?? '',
        pageText: (document.querySelector('main')?.innerText || document.body?.innerText || '')
          .replace(/[\t ]+/gu, ' ')
          .replace(/\n{3,}/gu, '\n\n'),
      }),
    });
    if (result?.documentId && result.result) {
      snapshot = result.result;
      documentId = result.documentId;
    }
  } catch {
    // Restricted browser pages still contribute their visible title and URL.
  }
  if (generation !== pageContextGeneration || (snapshot && tab.url && snapshot.url !== tab.url))
    return undefined;
  return {
    tab,
    documentId,
    context: {
      title: snapshot?.title ?? tab.title ?? '',
      url: snapshot?.url ?? tab.url ?? '',
      selectedText:
        typeof snapshot?.selectedText === 'string' ? snapshot.selectedText.slice(0, 16000) : '',
      pageText: typeof snapshot?.pageText === 'string' ? snapshot.pageText.slice(0, 24000) : '',
    },
  };
}

async function pageContextForTurn(generation, snapshot) {
  if (!(await readPageTab(generation, snapshot.tab))) return undefined;
  if (snapshot.documentId) {
    try {
      // Recheck the active document of this tab even when it reloads to the same URL.
      const [current] = await chrome.scripting.executeScript({
        target: { tabId: snapshot.tab.id },
        injectImmediately: true,
        func: () => globalThis.location.href,
      });
      if (current?.documentId !== snapshot.documentId || current.result !== snapshot.context.url)
        return undefined;
    } catch {
      return undefined;
    }
  }
  return snapshot.context;
}

async function submit() {
  if (decisionDialog.open || panelScopeLocked() || preparingWebSend || pendingCompactions.has(sessionSelect.value)) return;
  if (webLaunchPanel?.inputAssociated()) {
    const threadId = sessionSelect.value;
    const submittedDraftId = draftId;
    const text = prompt.value;
    const model = modelSelect.value;
    const permission = permissionSelect.value;
    preparingWebSend = true;
    let detached;
    try {
      detached = await webLaunchPanel.submit('confirmed');
    } finally {
      preparingWebSend = false;
      updateComposerDisabledState();
    }
    if (!detached || threadId !== sessionSelect.value || submittedDraftId !== draftId) return;
    if (prompt.value.trim()) detachedWebDraftId = submittedDraftId;
    if (
      !detached.unchanged || webLaunchPanel.inputAssociated() ||
      decisionDialog.open || approvalPending() || questionPending() || panelScopeLocked() ||
      isCurrentThreadRunning(activeThreadId, sessionSelect.value) ||
      text !== prompt.value || model !== modelSelect.value || permission !== permissionSelect.value
    ) return;
  }
  const submittedText = prompt.value;
  const submittedRevision = promptRevision;
  const submittedCatalog = catalogSelection;
  if (submittedCatalog && (submittedCatalog.scope !== catalogScope() || !canUseComposerCatalog())) return;
  const body = submittedText.trim();
  const selectedCompact = isCompactCommand(submittedCatalog?.command);
  const typedCompact = !submittedCatalog && detachedWebDraftId !== draftId && /^\/compact(?:\s|:|$)/iu.test(body);
  if (selectedCompact || typedCompact) {
    if (selectedCompact ? Boolean(body) : body.toLowerCase() !== '/compact') {
      showError(t('composerCompactNoArguments'));
      return;
    }
    await startCompaction(selectedCompact ? 'selected' : 'typed');
    return;
  }
  const message = composeCatalogMessage(body, submittedCatalog);
  if (
    message === null ||
    (!message && pendingAttachments.length === 0) ||
    choosingWorkspace ||
    sending ||
    !composerReady ||
    !transportReady ||
    pendingSubmissions.get(sessionSelect.value)?.uncertain ||
    knownTurns.get(sessionSelect.value)?.uncertain ||
    attachmentReadsInFlight > 0
  )
    return;
  const attachments = pendingAttachments.map(({ base64Data, mimeType, name }) => ({
    base64Data,
    mimeType,
    name,
  }));
  const rawUserMessage = {
    role: 'user',
    content: [
      { type: 'text', text: message },
      ...attachments.map(attachment => ({
        type: 'attachment',
        attachment: {
          kind: attachment.mimeType.startsWith('image/') ? 'image' : 'document',
          label: attachment.name,
          url: `data:${attachment.mimeType};base64,${attachment.base64Data}`,
        },
      })),
    ],
  };
  const modelRef = modelSelect.value;
  const permissionMode = permissionSelect.value;
  const selectedThreadId = sessionSelect.value;
  const explicitPermissionMode = selectedDraftPermission(selectedThreadId);
  const selectedWorkspace = draftWorkspaceSelection;
  const selectedDraftId = draftId;
  let preparedDraftId = draftId;
  const sendDetachedDraft = detachedWebDraftId === selectedDraftId;
  const includePageContext = !sendDetachedDraft && includePage.checked;
  const contextGeneration = pageContextGeneration;
  let createdThreadId = '';
  let preparedThreadId = '';
  let turnRequestStarted = false;
  const clientTurnId = crypto.randomUUID();
  sending = true;
  sendingStartedAt = Date.now();
  updateComposerDisabledState();
  clearError();
  showPendingUserMessage(selectedThreadId, message, rawUserMessage, sendingStartedAt);
  if (prompt.value === submittedText && catalogSelection === submittedCatalog) {
    prompt.value = '';
    if (submittedCatalog) setCatalogSelection(null);
    if (sendDetachedDraft) detachedWebDraftId = undefined;
  }
  prompt.style.height = 'auto';
  try {
    const pageSnapshot = includePageContext ? await collectPageContext(contextGeneration) : undefined;
    let threadId = selectedThreadId;
    if (!threadId) {
      const started = await client.request('thread/start', {
        ...(selectedWorkspace ? { cwd: selectedWorkspace.cwd } : {}),
        chrome: {
          title: message.split(/\r?\n/u)[0] || attachments[0]?.name || t('untitled'),
          ...(selectedWorkspace ? { workspaceSelectionToken: selectedWorkspace.selectionToken, draftId: selectedDraftId } : {}),
        },
      });
      threadId = started.thread.id;
      createdThreadId = threadId;
      currentCwd = started.thread.cwd || currentCwd;
      draftWorkspaceSelection = null;
      draftId = crypto.randomUUID();
      preparedDraftId = draftId;
      if (explicitPermissionMode)
        draftPermissionSelection = { threadId, draftId, mode: explicitPermissionMode };
      const option = document.createElement('option');
      option.value = threadId;
      option.textContent = started.thread.name || message.split(/\r?\n/u)[0] || t('untitled');
      sessionSelect.append(option);
      sessionSelect.value = threadId;
      conversationPicker.syncSelection();
      pendingUserMessage.threadId = threadId;
      renderThreadMessages(projectThreadMessages(streamView(threadId).project()), threadId);
      webLaunchPanel?.updateSelection();
    }
    preparedThreadId = threadId;
    const pageContext = pageSnapshot
      ? await pageContextForTurn(contextGeneration, pageSnapshot)
      : undefined;
    const browserTab = !sendDetachedDraft && (globalPanel || boundTabId !== null)
      ? await readPageTab(contextGeneration)
      : undefined;
    const browserGrant = browserTab
      ? await browserActions.reserve(browserTab.id, browserTab.windowId, threadId, clientTurnId)
      : undefined;
    if (browserGrant && contextGeneration !== pageContextGeneration)
      browserActions.releaseTurn(threadId, clientTurnId);
    submissionScopeThreadId = threadId;
    streamView(threadId).start(message, rawUserMessage, clientTurnId, sendingStartedAt);
    // Once the thread exists, its stream owns the optimistic user bubble.
    // The pre-thread placeholder must not be merged into that projection again.
    pendingUserMessage = null;
    renderThreadMessages(projectThreadMessages(streamView(threadId).project()), threadId);
    const turnRequest = {
      threadId,
      input: [
        ...(message ? [{ type: 'text', text: message }] : []),
        ...attachments.filter(attachment => attachment.mimeType.startsWith('image/'))
          .map(attachment => ({ type: 'image', url: `data:${attachment.mimeType};base64,${attachment.base64Data}` })),
      ],
      ...(modelRef ? { model: modelRef } : {}),
      chrome: {
        clientTurnId,
        ...(attachments.some(attachment => !attachment.mimeType.startsWith('image/'))
          ? { attachments: attachments.filter(attachment => !attachment.mimeType.startsWith('image/')) } : {}),
        permissionMode,
        ...(sendDetachedDraft ? { interpretSlashCommands: false } : {}),
        ...(pageContext && contextGeneration === pageContextGeneration ? { pageContext } : {}),
        ...(browserGrant && contextGeneration === pageContextGeneration ? { browserGrant } : {}),
      },
    };
    pendingSubmissions.set(threadId, {
      clientTurnId,
      startedAt: sendingStartedAt,
      request: turnRequest,
      uncertain: false,
    });
    turnRequestStarted = true;
    const startedTurn = await client.request('turn/start', turnRequest);
    if (selectedDraftPermission(threadId) === permissionMode) draftPermissionSelection = null;
    pendingSubmissions.delete(threadId);
    if (!settledTurns.has(`${threadId}/${startedTurn?.turn?.id}`)) {
      setRunningTurn(threadId, startedTurn?.turn?.id, undefined, true);
      applyTurnObservation(threadId, startedTurn?.chrome?.activeTurn, startedTurn?.turn?.id);
    }
    clearAttachments();
    await refreshAll(threadId);
  } catch (error) {
    const threadId = preparedThreadId || createdThreadId || selectedThreadId;
    browserActions.releaseTurn(threadId, clientTurnId);
    if (turnRequestStarted && error?.requestSent !== false) {
      approvals.cancelTurn(threadId, clientTurnId);
      const pending = pendingSubmissions.get(threadId);
      // Native acceptance can race the transport failure. Keep that exact run
      // available for Stop; otherwise freeze the original submission to read it.
      if (pending) pending.uncertain = true;
      if (createdThreadId) await refreshAll(createdThreadId);
      showError(t('unknownSend'));
    } else {
      pendingSubmissions.delete(threadId);
      if (threadId) streamView(threadId).cancelStart(clientTurnId);
      clearPendingUserMessage();
      if (threadId && threadId === sessionSelect.value)
        renderThreadMessages(projectThreadMessages(streamView(threadId).project()), threadId);
      if (createdThreadId) await refreshAll(createdThreadId);
      const canRestoreCatalog = promptRevision === submittedRevision &&
        draftId === preparedDraftId && sessionSelect.value === threadId &&
        !webLaunchPanel?.inputAssociated();
      if (!prompt.value && !catalogSelection && (!submittedCatalog || canRestoreCatalog)) {
        prompt.value = submittedCatalog ? submittedText : message;
        if (submittedCatalog) setCatalogSelection(submittedCatalog.command);
        if (sendDetachedDraft && selectedDraftId === draftId && threadId === sessionSelect.value)
          detachedWebDraftId = selectedDraftId;
        prompt.dispatchEvent(new Event('input'));
      }
      showError(error);
    }
  } finally {
    sending = false;
    submissionScopeThreadId = '';
    updateComposerDisabledState();
    updateActivity();
    // A server request can arrive before admission returns. Keep subsequent
    // typing inside its answer field, especially when the answer is secret.
    if (!decisionDialog.open && !questions.hasPending && !approvalPending()) prompt.focus();
  }
}

async function stopCurrentTurn() {
  if (
    !activeThreadId ||
    !activeTurnId ||
    knownTurns.get(activeThreadId)?.uncertain ||
    sending ||
    !transportReady
  )
    return;
  const threadId = activeThreadId;
  approvals.cancelTurn(threadId, activeTurnId);
  browserActions.releaseTurn(threadId, activeTurnId);
  clearQuestions();
  stoppingThreadId = threadId;
  sending = true;
  updateComposerDisabledState();
  clearError();
  updateActivity();
  try {
    await client.request('turn/interrupt', {
      threadId: activeThreadId,
      ...(activeTurnId ? { turnId: activeTurnId } : {}),
    });
    await refreshAll(sessionSelect.value);
  } catch (error) {
    if (error?.requestSent === false) stoppingThreadId = '';
    showError(error?.requestSent === false ? error : t('unknownStop'));
  } finally {
    sending = false;
    updateComposerDisabledState();
    updateActivity();
  }
}

sessionSelect.addEventListener('change', () => {
  conversationPicker.syncSelection();
  approvals.cancelAll();
  clearQuestions();
  workspace.invalidate();
  draftWorkspaceSelection = null;
  draftId = crypto.randomUUID();
  setCatalogSelection(null);
  draftPermissionSelection = null;
  const nextThread = sessionSelect.value;
  webLaunchPanel.updateSelection();
  if (!webLaunchPanel.inputAssociated()) {
    clearAttachments();
    updateActivity();
    void refreshAll(nextThread);
    return;
  }
  void (async () => {
    if (!(await webLaunchPanel.beforeSwitch(nextThread))) {
      updateComposerDisabledState();
      return;
    }
    clearAttachments();
    await refreshAll(nextThread);
  })();
});
permissionSelect.addEventListener('change', () => {
  if (
    permissionSelect.value === 'full' &&
    lastPermissionMode !== 'full' &&
    !globalThis.confirm(t('fullConfirm'))
  ) {
    permissionSelect.value = lastPermissionMode;
    return;
  }
  lastPermissionMode = permissionSelect.value;
  if (!webLaunchPanel?.inputAssociated())
    draftPermissionSelection = { threadId: sessionSelect.value, draftId, mode: permissionSelect.value };
  updateComposerDisabledState();
  webLaunchPanel?.edit();
});
modelSelect.addEventListener('change', () => {
  modelSelect.title = modelSelect.selectedOptions[0]?.textContent || '';
  webLaunchPanel?.edit('model');
});
fileInput.addEventListener('change', () => {
  void addAttachments(fileInput.files ?? [])
    .catch(showError)
    .finally(() => {
      fileInput.value = '';
    });
});
send.addEventListener('click', () => {
  if (decisionDialog.open || panelScopeLocked()) return;
  const webAction = selectedWebAction();
  if (webAction?.type === 'stop')
    void webLaunchPanel.stop(activeThreadId === sessionSelect.value ? activeTurnId : '');
  else if (!webAction && isCurrentThreadRunning(activeThreadId, sessionSelect.value)) void stopCurrentTurn();
  else void submit();
});
prompt.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229 || addMenu.onPromptKeydown(event)) return;
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (selectedWebAction()?.type === 'stop' || isCurrentThreadRunning(activeThreadId, sessionSelect.value)) return;
    void submit();
  }
});
prompt.addEventListener('input', event => {
  promptRevision += 1;
  if (compactionFeedback?.threadId === sessionSelect.value) compactionFeedback = undefined;
  if (!prompt.value && detachedWebDraftId === draftId) detachedWebDraftId = undefined;
  webLaunchPanel?.edit(event.isComposing ? undefined : 'prompt');
  resizePrompt();
  updateComposerDisabledState();
  if (event.isComposing) addMenu.updateInline(null);
  else updateInlineCatalog();
});
prompt.addEventListener('compositionstart', () => addMenu.updateInline(null));
prompt.addEventListener('compositionend', updateInlineCatalog);
includePage.addEventListener('change', () => { pageContextChoiceChanged = true; });
refreshButton.addEventListener('click', () => void refreshAll());
settingsButton.addEventListener('click', () => chrome.runtime.openOptionsPage());

function onPanelTabActivated({ tabId, windowId }) {
  if (!globalPanel || windowId !== panelWindowId) return;
  pageContextGeneration += 1;
  activePanelTabId = tabId;
  updatePanelScopeAvailability();
}

function onPanelTabReplaced(addedTabId, removedTabId) {
  if (!globalPanel || activePanelTabId !== removedTabId) return;
  pageContextGeneration += 1;
  activePanelTabId = addedTabId;
}

function onPanelTabAttached(tabId, { newWindowId }) {
  if (tabId !== boundTabId) return;
  panelWindowId = newWindowId;
  updatePanelScopeAvailability();
}

function onPanelTabDetached(tabId) {
  invalidatePageContext(tabId);
  if (tabId !== boundTabId) return;
  panelWindowId = undefined;
  scopeButton.disabled = true;
}

function composerWorkPending() {
  return sending || preparingWebSend || Boolean(stoppingThreadId) || pendingSubmissions.size > 0 || choosingWorkspace ||
    pendingCompactions.has(sessionSelect.value) ||
    [...knownTurns.values()].some(turn => turn.uncertain);
}

function hasDraftSettings() {
  return Boolean(draftWorkspaceSelection || selectedDraftPermission(sessionSelect.value));
}

function hasPanelWorkToKeep() {
  return composerWorkPending() || Boolean(activeThreadId) ||
    approvalPending() || questionPending() || decisionDialog.open || webLaunchPanel?.inputAssociated() ||
    Boolean(prompt.value) || Boolean(catalogSelection) || pendingAttachments.length > 0 ||
    attachmentReadsInFlight > 0 || hasDraftSettings();
}

function showPanelScopeError(code) {
  if (code === PanelScopeError.OtherWindow) showError(t('panelScopeOtherWindow'));
  else if (code === PanelScopeError.TargetBusy) showError(t('panelScopeTargetBusy'));
  else if (code === PanelScopeError.CachedGlobalBusy) showError(t('panelScopeCachedGlobalBusy'));
}

function panelScopeLocked() {
  return replacingPanel || cachedPanelRelease !== undefined;
}

function updatePanelScopeAvailability() {
  scopeButton.disabled = scopeButton.hidden || switchingScope || panelScopeLocked() ||
    panelWindowId === undefined || activePanelTabId === null;
}

function releaseCachedPanel(releaseId) {
  if (!cachedPanelRelease || cachedPanelRelease.id !== releaseId) return;
  clearTimeout(cachedPanelRelease.timer);
  cachedPanelRelease = undefined;
  updatePanelScopeAvailability();
  updateComposerDisabledState();
}

function handleCachedPanelRelease(message, sender, reply) {
  if ((message?.type !== SidePanelMessage.ReserveCachedGlobal && message?.type !== SidePanelMessage.ReleaseCachedGlobal) ||
      message.windowId !== panelWindowId || sender.id !== chrome.runtime.id ||
      sender.url !== chrome.runtime.getURL('background.js') || typeof message.releaseId !== 'string') return;
  if (message.type === SidePanelMessage.ReleaseCachedGlobal) {
    releaseCachedPanel(message.releaseId);
    return;
  }
  const remaining = message.expiresAt - Date.now();
  const canRelease = document.hidden && !switchingScope && !panelScopeLocked() && !hasPanelWorkToKeep() &&
    remaining > 0 && remaining <= PANEL_SCOPE_TIMEOUT_MS;
  if (canRelease) {
    const id = message.releaseId;
    cachedPanelRelease = { id, timer: setTimeout(() => releaseCachedPanel(id), remaining) };
    updatePanelScopeAvailability();
    updateComposerDisabledState();
  }
  reply({ canRelease });
}

function displayPanelScope(preference) {
  preferredGlobalScope = typeof preference === 'boolean' ? preference : globalPanel;
  scopeButton.setAttribute('aria-pressed', String(preferredGlobalScope));
  const label = preferredGlobalScope
    ? 'panelScopeGlobal'
    : (globalPanel ? 'panelScopeNextTab' : 'panelScopeTab');
  scopeButton.setAttribute('aria-description', t(label));
}

function onPanelScopePreferenceChanged(changes, area) {
  if (area !== 'session' || !Object.hasOwn(changes, PANEL_SCOPE_PREFERENCE)) return;
  scopePreferenceRevision += 1;
  displayPanelScope(changes[PANEL_SCOPE_PREFERENCE].newValue?.global);
}

function initializePanelScope() {
  if ((!globalPanel && boundTabId === null) || !supportsGlobalSidePanel(globalThis.chrome)) return;
  displayPanelScope(globalPanel);
  chrome.storage?.onChanged?.addListener(onPanelScopePreferenceChanged);
  if (globalPanel) chrome.runtime.onMessage?.addListener(handleCachedPanelRelease);
  const initialRevision = scopePreferenceRevision;
  void (async () => {
    const saved = await chrome.storage?.session?.get(PANEL_SCOPE_PREFERENCE);
    if (scopePreferenceRevision === initialRevision) displayPanelScope(saved?.[PANEL_SCOPE_PREFERENCE]?.global);
  })().catch(() => {}).finally(() => {
    scopeButton.hidden = false;
    updatePanelScopeAvailability();
  });
  scopeButton.addEventListener('click', async () => {
    if (scopeButton.disabled) return;
    const preference = !preferredGlobalScope;
    const revision = scopePreferenceRevision;
    const replace = globalPanel && !preference;
    if (replace && hasPanelWorkToKeep()) {
      showError(t('panelScopeSourceBusy'));
      return;
    }
    const carrySelection = replace || (preference && !globalPanel && !webLaunchPanel?.inputAssociated());
    const windowId = panelWindowId;
    const tabId = activePanelTabId;
    const selection = sessionSelect.value;
    const includePageAtSwitch = includePage.checked;
    let followSwitchId;
    switchingScope = true;
    scopeButton.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({
        type: SidePanelMessage.SwitchScope,
        windowId,
        tabId,
        global: preference,
        ...(carrySelection && { selection, includePage: includePageAtSwitch }),
      });
      if (!result?.ok) {
        showPanelScopeError(result?.code);
        return;
      }
      if (replace) {
        followSwitchId = result.followSwitchId;
        if (!followSwitchId || windowId !== panelWindowId || tabId !== activePanelTabId ||
            selection !== sessionSelect.value || includePageAtSwitch !== includePage.checked) return;
        if (hasPanelWorkToKeep()) {
          showError(t('panelScopeSourceBusy'));
          return;
        }
        replacingPanel = true;
        updateComposerDisabledState();
        const completed = chrome.runtime.sendMessage({
          type: SidePanelMessage.WaitFollowSwitch, windowId, tabId, followSwitchId,
        }).catch(() => ({ ok: false }));
        // The clicked panel, rather than the worker, still has Chrome's transient user activation.
        await openTabSidePanel(chrome, tabId, windowId);
        followSwitchId = undefined;
        const status = await completed;
        if (!status?.ok) showPanelScopeError(status?.code);
      } else if (scopePreferenceRevision === revision) displayPanelScope(preference);
    } catch {
      // The panel or active tab can change while Chrome is handling the switch.
    } finally {
      if (followSwitchId) {
        void chrome.runtime.sendMessage({
          type: SidePanelMessage.CancelFollowSwitch, windowId, tabId, followSwitchId,
        }).catch(() => {});
      }
      switchingScope = false;
      if (replacingPanel) {
        replacingPanel = false;
        updateComposerDisabledState();
      }
      updatePanelScopeAvailability();
    }
  });
  void (async () => {
    panelWindowLoading = true;
    try {
      panelWindowId = globalPanel
        ? (await chrome.windows.getCurrent()).id
        : (await contextTabs.get(boundTabId)).windowId;
    } finally {
      panelWindowLoading = false;
    }
    if (panelWindowId === undefined) return;
    if (globalPanel) {
      void (async () => {
        const [tab] = await contextTabs.query({ active: true, windowId: panelWindowId });
        activePanelTabId ??= tab?.id ?? null;
        updatePanelScopeAvailability();
      })().catch(() => {});
    } else {
      updatePanelScopeAvailability();
    }
    if (!acceptingScopeContinuation) return;
    const result = await chrome.runtime.sendMessage({
      type: SidePanelMessage.TakeContinuation, windowId: panelWindowId,
      ...(globalPanel ? {} : { tabId: boundTabId }),
    });
    if (result?.ok) {
      if (acceptingScopeContinuation) scopeContinuation = result.continuation;
    } else if (!errorLine.textContent) {
      // Actionable codes here come from a matching mode switch that opened this panel.
      showPanelScopeError(result?.code);
    }
  })().catch(() => {});
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshAll();
});
if (boundTabId !== null || globalPanel) {
  contextTabs?.onUpdated?.addListener(onPageTabUpdated);
  contextTabs?.onDetached?.addListener(onPanelTabDetached);
  contextTabs?.onAttached?.addListener(onPanelTabAttached);
  contextTabs?.onActivated?.addListener(onPanelTabActivated);
  contextTabs?.onReplaced?.addListener(onPanelTabReplaced);
  contextTabs?.onRemoved?.addListener(invalidatePageContext);
}
window.addEventListener('unload', () => {
  globalThis.chrome?.storage?.onChanged?.removeListener(onPanelScopePreferenceChanged);
  if (globalPanel) globalThis.chrome?.runtime?.onMessage?.removeListener(handleCachedPanelRelease);
  if (cachedPanelRelease) clearTimeout(cachedPanelRelease.timer);
  for (const operation of pendingCompactions.values()) clearTimeout(operation.timer);
  pendingCompactions.clear();
  compactionConnection += 1;
  if (boundTabId !== null || globalPanel) {
    pageContextGeneration += 1;
    contextTabs?.onUpdated?.removeListener(onPageTabUpdated);
    contextTabs?.onDetached?.removeListener(onPanelTabDetached);
    contextTabs?.onAttached?.removeListener(onPanelTabAttached);
    contextTabs?.onActivated?.removeListener(onPanelTabActivated);
    contextTabs?.onReplaced?.removeListener(onPanelTabReplaced);
    contextTabs?.onRemoved?.removeListener(invalidatePageContext);
  }
  addMenu.dispose();
  conversationPicker.dispose();
  decisionObserver.disconnect();
  if (decisionDialog.open) decisionDialog.close();
  workspace.dispose();
  questions.dispose();
  approvals.dispose();
  webLaunchPanel?.dispose();
  client.disconnect();
  activityView.dispose();
  messageRenderer.dispose();
  if (streamRenderTimer !== null) clearTimeout(streamRenderTimer);
}, { once: true });

webLaunchPanel = createWebLaunchPanel({
  document,
  tabId: boundTabId,
  readComposer: () => ({
    prompt: prompt.value,
    threadId: sessionSelect.value,
    modelRef: modelSelect.value,
    permissionMode: permissionSelect.value,
    attachments: pendingAttachments.length,
    attachmentReads: attachmentReadsInFlight,
    ready: composerReady && transportReady,
    busy: sending || approvalPending() || questionPending() || Boolean(catalogSelection) ||
      pendingCompactions.has(sessionSelect.value),
    scopeBusy: composerWorkPending() || hasDraftSettings() || Boolean(catalogSelection),
  }),
  installComposer: input => {
    if ((input.threadId !== undefined && input.threadId !== sessionSelect.value) ||
        input.clearPrompt || typeof input.prompt === 'string') {
      promptRevision += 1;
      setCatalogSelection(null);
      addMenu.updateInline(null);
    }
    if (input.threadId !== undefined && input.threadId !== sessionSelect.value) {
      clearQuestions();
      workspace.invalidate();
      draftWorkspaceSelection = null;
      draftId = crypto.randomUUID();
      draftPermissionSelection = null;
    }
    if (input.threadId !== undefined && input.threadId !== sessionSelect.value) approvals.cancelAll();
    if (input.clearPrompt) prompt.value = '';
    if (typeof input.prompt === 'string') prompt.value = input.prompt;
    if (input.permissionMode) {
      permissionSelect.value = input.permissionMode;
      lastPermissionMode = input.permissionMode;
      modelSelect.value = '';
    }
    if (input.includePage !== undefined) includePage.checked = input.includePage;
    if (
      input.threadId &&
      ![...sessionSelect.options].some(option => option.value === input.threadId)
    ) {
      const option = sessionSelect.querySelector('option[hidden]') ?? document.createElement('option');
      option.value = input.threadId;
      option.textContent = t('newChat');
      // Keep the draft selected without adding it to the conversation picker.
      option.hidden = true;
      option.disabled = true;
      sessionSelect.append(option);
    }
    if (input.threadId !== undefined) {
      sessionSelect.value = input.threadId;
      conversationPicker.syncSelection();
      webLaunchPanel?.updateSelection();
    }
    resizePrompt();
  },
  refreshThread: threadId => refreshAll(threadId),
  onSubmitInput: ({ launchId, threadId, prompt: submittedPrompt }) => {
    if (threadId !== sessionSelect.value || threadId !== subscribedThreadId) return;
    const view = streamView(threadId);
    view.start(submittedPrompt.trim(), undefined, launchId);
    renderThreadMessages(projectThreadMessages(view.project()), threadId);
  },
  onWithdrawSubmitInput: ({ launchId, threadId }) => {
    const view = streamViews.get(threadId);
    if (!view) return;
    view.cancelStart(launchId);
    if (threadId === sessionSelect.value && threadId === subscribedThreadId)
      renderThreadMessages(projectThreadMessages(view.project()), threadId);
  },
  onReceipt: response => {
    const threadId = response.threadId;
    const turnId = response.internal?.clientTurnId;
    const execution = response.receipt?.execution;
    const launchId = response.receipt?.launchId;
    const view = threadId && streamViews.get(threadId);
    if (view && launchId && turnId && response.matchesSubmission && response.internal?.notSent !== true) {
      let changed = view.identifyInput(launchId, turnId);
      if (execution?.executionSettled === true)
        changed = view.finishSubmission(launchId, response.internal?.nativeRunId) || changed;
      if (changed && threadId === sessionSelect.value && threadId === subscribedThreadId)
        renderThreadMessages(projectThreadMessages(view.project()), threadId);
    }
    const expectedTurnId = pendingSubmissions.get(threadId)?.clientTurnId || knownTurns.get(threadId)?.id;
    if (
      threadId &&
      turnId &&
      execution?.status === 'running' &&
      !settledTurns.has(`${threadId}/${turnId}`) &&
      (!expectedTurnId || expectedTurnId === turnId)
    ) {
      if (threadId === sessionSelect.value)
        setRunningTurn(threadId, turnId, response.internal?.nativeRunId, true);
      else
        knownTurns.set(threadId, {
          id: turnId,
          nativeRunId: response.internal?.nativeRunId,
          uncertain: false,
          startedAt: knownTurns.get(threadId)?.startedAt || Date.now(),
        });
    }
    if (
      threadId &&
      turnId &&
      execution?.executionSettled === true &&
      ['completed', 'failed', 'interrupted'].includes(execution.status) &&
      expectedTurnId === turnId &&
      knownTurns.get(threadId)?.id === turnId
    ) {
      recordTurnCompletion(threadId, { id: turnId, status: execution.status });
      if (response.isCurrentLaunch === false && threadId === sessionSelect.value)
        void refreshCurrentHistory(threadId);
    }
  },
  onChange: () => {
    updateComposerDisabledState();
    updateActivity();
  },
  onError: showError,
  onClearError: clearError,
  isTurnSettled: (threadId, turnId) => settledTurns.has(`${threadId}/${turnId}`),
});
initializePanelScope();
void refreshAll();
