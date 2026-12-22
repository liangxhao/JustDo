// @vitest-environment jsdom
import fs from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PanelScopeError, SidePanelMessage } from '../conversation-overlay/modules/tab-side-panel.js';

const mock = vi.hoisted(() => ({
  notify: (_method: string, _params: unknown) => {},
  request: vi.fn(),
  disconnect: vi.fn(),
  renderMessages: vi.fn(),
  startStream: vi.fn(),
  openDelivery: null as null | ((threadId: string, source: string) => Promise<void>),
  openMessageFile: null as null | ((threadId: string, link: { sourceKind: string; target: string }) => Promise<void>),
  questionOptions: null as null | {
    respond: (threadId: string, requestId: string, response: unknown) => Promise<unknown>;
  },
  questions: {
    hasPending: false,
    setQuestions: vi.fn(), setSuspended: vi.fn(), clear: vi.fn(), dispose: vi.fn(),
  },
}));

vi.mock('../conversation-overlay/modules/appearance.js', () => ({ initializeAppearance: async () => {} }));
vi.mock('../conversation-overlay/modules/conversation-client.js', () => ({
  AppServerClient: class {
    constructor(notify: typeof mock.notify) { mock.notify = notify; }
    request = (method: string, params: unknown) => mock.request(method, params);
    disconnect = mock.disconnect;
  },
}));
vi.mock('../conversation-overlay/modules/sidepanel-questions.js', () => ({
  createQuestionPanel: (_element: HTMLElement, options: typeof mock.questionOptions) => {
    mock.questionOptions = options;
    return mock.questions;
  },
}));
vi.mock('../conversation-overlay/modules/sidepanel-messages.js', () => ({
  createMessageRenderer: (_element: HTMLElement, options: {
    openDelivery: typeof mock.openDelivery;
    openMessageFile: typeof mock.openMessageFile;
  }) => {
    mock.openDelivery = options.openDelivery;
    mock.openMessageFile = options.openMessageFile;
    return { render: mock.renderMessages, dispose: vi.fn() };
  },
}));
vi.mock('../conversation-overlay/modules/sidepanel-activity.js', () => ({
  createRunActivityView: () => ({ render: vi.fn(), dispose: vi.fn() }),
}));
vi.mock('../conversation-overlay/modules/sidepanel-stream.js', () => ({
  ChromeExtensionStream: class {
    id: string;
    constructor(id: string) { this.id = id; }
    project() { return { id: this.id, turns: [] }; }
    setHistory() {}
    start = mock.startStream;
    identifyInput() { return false; }
    cancelStart() {}
    bindRun() { return true; }
    finish() {}
    finishCompleted() {}
  },
  foldChromeExtensionEntries: (entries: unknown) => entries,
  isChromeQuestionTool: () => false,
}));

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const extensionUrl = (path: string) => `chrome-extension://test-extension/${path}`;
const question = { requestId: 'ask_one', questions: [{ id: 'target', question: 'Where?',
  options: [{ id: 'dev', label: 'Development' }, { id: 'prod', label: 'Production' }] }],
  waitPolicy: { mode: 'required' } };
const goalCommand = { key: 'goal', name: 'goal', description: 'Set a goal', source: 'native', acceptsArgs: true };
const compactCommand = {
  key: 'compact', name: 'compact', description: 'Compact context', source: 'native', acceptsArgs: false, executeLocal: true,
};
const visualizeSkill = {
  key: 'visualize', name: 'visualize', description: 'Create charts', source: 'skill', skillDisplayName: 'Visualize',
};

async function mount({ beforeThreadList, threadList, catalog }: {
  beforeThreadList?: () => Promise<void>;
  threadList?: (params: { cursor?: string; chrome?: { selectedThreadId?: string } }) => unknown;
  catalog?: (params: { threadId?: string }) => unknown;
} = {}) {
  document.documentElement.innerHTML = fs.readFileSync(
    'plugins/chrome-extensions/chrome-assistant/conversation-overlay/sidepanel.html', 'utf8',
  );
  mock.request.mockImplementation(async (method: string, params: {
    threadId?: string; cursor?: string; chrome?: { selectedThreadId?: string };
  }) => {
    if (method === 'thread/list') {
      if (beforeThreadList) await beforeThreadList();
      if (threadList) return threadList(params);
      return { data: [{ id: 'one' }, { id: 'two' }, { id: 'created' }] };
    }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [],
      chrome: { display: { id: params.threadId, turns: [] }, activeTurn: null } } };
    if (method === 'chrome/composer/options') return {
      cwd: 'E:/default', recentCwds: [], modelRef: 'p/m', permissionMode: params.threadId ? 'ask' : 'full',
    };
    if (method === 'chrome/composer/catalog') return catalog ? catalog(params) : { commands: [] };
    if (method === 'model/list') return { data: [{ id: 'p/m', displayName: 'Model' }], nextCursor: null };
    if (method === 'chrome/questions/list') return { questions: [question] };
    if (method === 'thread/start') return { thread: { id: 'created', cwd: 'E:/selected folder', name: 'Created' } };
    if (method === 'turn/start') return { turn: { id: 'turn', status: 'inProgress' } };
    if (method === 'chrome/workspace/select') return { cwd: 'E:/selected folder', selectionToken: 'chosen-once' };
    return {};
  });
  const dialog = element<HTMLDialogElement>('decisionDialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  // Import the real entry point: declaration-order errors and missing adapters fail here.
  await import('../conversation-overlay/sidepanel.js');
  await vi.waitFor(() => expect(element<HTMLSelectElement>('model').disabled).toBe(false));
  expect(element('error').textContent).toBe('');
}

async function selectThread(id: string) {
  const select = element<HTMLSelectElement>('session');
  select.value = id;
  select.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(element<HTMLSelectElement>('model').disabled).toBe(false));
  await flush();
}

function sendPromptWithPageContext() {
  element<HTMLInputElement>('includePage').checked = true;
  const prompt = element<HTMLTextAreaElement>('prompt');
  prompt.value = 'Summarize the page';
  prompt.dispatchEvent(new Event('input'));
  element<HTMLButtonElement>('send').click();
}

describe('side panel interactions', () => {
  it.each(['plus', 'inline', 'typed'] as const)('compacts an existing thread through the %s entry point', async entry => {
    await mount({ catalog: ({ threadId }) => ({ commands: threadId ? [compactCommand] : [] }) });
    await selectThread('one');
    const initial = mock.request.getMockImplementation()!;
    mock.request.mockImplementation((method, params) => method === 'chrome/thread/compact'
      ? Promise.resolve({ operationId: params.operationId, status: 'completed' })
      : initial(method, params));
    const prompt = element<HTMLTextAreaElement>('prompt');
    const send = element<HTMLButtonElement>('send');
    if (entry === 'plus') {
      element('attach').click();
      const row = () => document.querySelector<HTMLButtonElement>('#addMenu [aria-label="/compact"]');
      await vi.waitFor(() => expect(row()).not.toBeNull());
      row()!.click();
    } else {
      prompt.value = entry === 'inline' ? '/comp' : '/compact';
      prompt.dispatchEvent(new Event('input'));
      if (entry === 'inline') {
        const row = () => document.querySelector<HTMLElement>('#composerInlineList [aria-label="/compact"]');
        await vi.waitFor(() => expect(row()).not.toBeNull());
        row()!.click();
        expect(document.querySelector('#composerCatalogChip:not(.hidden)')?.textContent).toContain('/compact');
        expect(prompt.value).toBe('');
        expect(mock.request).not.toHaveBeenCalledWith('chrome/thread/compact', expect.anything());
      }
      send.click();
    }
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('chrome/thread/compact', {
      threadId: 'one', operationId: expect.stringMatching(/^[a-f\d-]{36}$/iu),
    }));
    expect(mock.request.mock.calls.filter(([method]) => method === 'chrome/thread/compact')).toHaveLength(1);
    expect(mock.request).not.toHaveBeenCalledWith('turn/start', expect.anything());
    expect(mock.request).not.toHaveBeenCalledWith('thread/start', expect.anything());
  });

  it('preserves a nonempty draft and checks the same compaction after an uncertain start', async () => {
    await mount({ catalog: () => ({ commands: [compactCommand] }) });
    await selectThread('one');
    const initial = mock.request.getMockImplementation()!;
    const status = deferred<{ operationId: string; status: 'completed' }>();
    mock.request.mockImplementation((method, params) => {
      if (method === 'chrome/thread/compact')
        return Promise.reject(Object.assign(new Error('Connection interrupted'), { requestSent: true }));
      if (method === 'chrome/thread/compaction/status') return status.promise;
      return initial(method, params);
    });
    const prompt = element<HTMLTextAreaElement>('prompt');
    const row = () => document.querySelector<HTMLButtonElement>('#addMenu [aria-label="/compact"]');
    prompt.value = 'Keep this draft';
    prompt.dispatchEvent(new Event('input'));
    element('attach').click();
    await vi.waitFor(() => expect(row()?.disabled).toBe(true));
    row()!.click();
    expect(prompt.value).toBe('Keep this draft');
    expect(mock.request).not.toHaveBeenCalledWith('chrome/thread/compact', expect.anything());

    element('attach').click();
    prompt.value = '';
    prompt.dispatchEvent(new Event('input'));
    element('attach').click();
    await vi.waitFor(() => expect(row()?.disabled).toBe(false));
    row()!.click();
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('chrome/thread/compaction/status', {
      threadId: 'one', operationId: expect.any(String),
    }), { timeout: 5000 });
    const starts = mock.request.mock.calls.filter(([method]) => method === 'chrome/thread/compact');
    expect(starts).toHaveLength(1);
    expect(mock.request).toHaveBeenCalledWith('chrome/thread/compaction/status', starts[0]![1]);
    status.resolve({ operationId: starts[0]![1].operationId, status: 'completed' });
    await vi.waitFor(() => expect(element('composerCompactionStatus').dataset.status).toBe('completed'));
    expect(mock.request).not.toHaveBeenCalledWith('turn/start', expect.anything());
  });

  it('resumes checking a retained compaction after opening a fresh panel', async () => {
    await mount();
    const initial = mock.request.getMockImplementation()!;
    const operationId = crypto.randomUUID();
    const status = deferred<{ operationId: string; status: 'completed' }>();
    mock.request.mockImplementation(async (method, params) => {
      if (method === 'chrome/composer/options' && params.threadId === 'one') {
        return { ...await initial(method, params), pendingCompaction: { operationId, status: 'pending' } };
      }
      if (method === 'chrome/thread/compaction/status') return status.promise;
      return initial(method, params);
    });
    const select = element<HTMLSelectElement>('session');
    select.value = 'one';
    select.dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('chrome/thread/compaction/status', {
      threadId: 'one', operationId,
    }), { timeout: 4000 });
    expect(element<HTMLButtonElement>('send').disabled).toBe(true);
    expect(mock.request).not.toHaveBeenCalledWith('chrome/thread/compact', expect.anything());
    status.resolve({ operationId, status: 'completed' });
    await vi.waitFor(() => expect(element('composerCompactionStatus').dataset.status).toBe('completed'));
  });

  it('uses an updated history notification to recheck a compaction after automatic polling ends', async () => {
    await mount();
    await selectThread('one');
    const initial = mock.request.getMockImplementation()!;
    let status = 'pending';
    mock.request.mockImplementation(async (method, params) => {
      if (method === 'chrome/thread/compact') return { operationId: params.operationId, status: 'pending' };
      if (method === 'chrome/thread/compaction/status') return { operationId: params.operationId, status };
      return initial(method, params);
    });
    const prompt = element<HTMLTextAreaElement>('prompt');
    const statusChecks = () => mock.request.mock.calls.filter(([method]) => method === 'chrome/thread/compaction/status');
    vi.useFakeTimers();
    try {
      prompt.value = '/compact';
      prompt.dispatchEvent(new Event('input'));
      element('send').click();
      await flush();
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      expect(statusChecks()).toHaveLength(35);
      expect(element<HTMLButtonElement>('send').disabled).toBe(true);

      status = 'completed';
      mock.notify('chrome/thread/updated', { threadId: 'one', historyChanged: true });
      await flush();
      expect(statusChecks()).toHaveLength(36);
      expect(statusChecks().at(-1)?.[1]).toEqual(statusChecks()[0]![1]);
      expect(element('composerCompactionStatus').dataset.status).toBe('completed');
      prompt.value = 'Continue the conversation';
      prompt.dispatchEvent(new Event('input'));
      expect(element('composerCompactionStatus').classList.contains('hidden')).toBe(true);
      expect(element<HTMLButtonElement>('send').disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a typed compact command editable when an older host has no compaction method', async () => {
    await mount();
    await selectThread('one');
    const initial = mock.request.getMockImplementation()!;
    mock.request.mockImplementation((method, params) => method === 'chrome/thread/compact'
      ? Promise.reject(Object.assign(new Error('Method not found.'), {
        requestSent: true, responseReceived: true, rpcCode: -32601,
      }))
      : initial(method, params));
    const prompt = element<HTMLTextAreaElement>('prompt');
    const send = element<HTMLButtonElement>('send');
    prompt.value = '/compact';
    prompt.dispatchEvent(new Event('input'));
    send.click();
    await vi.waitFor(() => expect(element('error').textContent).toContain('Context compaction is unavailable'));
    expect(prompt.value).toBe('/compact');
    expect(send.disabled).toBe(false);
    expect(mock.request).not.toHaveBeenCalledWith('chrome/thread/compaction/status', expect.anything());
    expect(mock.request).not.toHaveBeenCalledWith('turn/start', expect.anything());
  });

  it('offers commands and skills before creating a chat and sends a selected Goal as a native command', async () => {
    await mount({ catalog: () => ({ commands: [goalCommand, visualizeSkill] }) });
    const prompt = element<HTMLTextAreaElement>('prompt');
    const send = element<HTMLButtonElement>('send');
    const command = () => document.querySelector<HTMLButtonElement>('#addMenu [aria-label="/goal"]');
    const chip = () => document.querySelector('#composerCatalogChip:not(.hidden)');

    element('attach').click();
    await vi.waitFor(() => expect(command()).not.toBeNull());
    expect(mock.request).toHaveBeenCalledWith('chrome/composer/catalog', {});
    expect(mock.request).not.toHaveBeenCalledWith('thread/start', expect.anything());
    expect(document.querySelector('#addMenu [aria-label="/visualize"]')?.textContent).toContain('Create charts');
    command()!.click();
    expect(chip()?.textContent).toContain('/goal');
    expect(prompt.value).toBe('');
    expect(send.disabled).toBe(true);

    prompt.value = 'Review the backlog';
    prompt.dispatchEvent(new Event('input'));
    prompt.setSelectionRange(0, 0);
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    expect(chip()).toBeNull();
    expect(prompt.value).toBe('Review the backlog');

    element('attach').click();
    await vi.waitFor(() => expect(command()).not.toBeNull());
    command()!.click();
    send.click();
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
      threadId: 'created',
      input: [{ type: 'text', text: '/goal start Review the backlog' }],
    })));
    expect(chip()).toBeNull();
  });

  it.each([false, true])('keeps manual slash text editable until an inline result is selected (%s)', async select => {
    await mount({ catalog: () => ({ commands: [goalCommand, visualizeSkill] }) });
    const prompt = element<HTMLTextAreaElement>('prompt');
    prompt.value = select ? '/vis' : '/goal';
    prompt.dispatchEvent(new Event('input'));
    const option = () => document.querySelector<HTMLButtonElement>(
      `#composerInlineList [aria-label="${select ? '/visualize' : '/goal'}"]`,
    );
    await vi.waitFor(() => expect(option()).not.toBeNull());
    expect(document.querySelector('#composerCatalogChip:not(.hidden)')).toBeNull();
    if (select) {
      option()!.click();
      expect(prompt.value).toBe('');
      expect(document.querySelector('#composerCatalogChip:not(.hidden)')?.textContent).toContain('/visualize');
      prompt.value = 'Show the results';
      prompt.dispatchEvent(new Event('input'));
    }
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
      input: [{ type: 'text', text: select ? '/visualize Show the results' : '/goal' }],
    })));
  });

  it('ignores a catalog response after switching conversations', async () => {
    const oldCatalog = deferred<{ commands: typeof visualizeSkill[] }>();
    await mount({ catalog: ({ threadId }) => threadId ? { commands: [goalCommand] } : oldCatalog.promise });
    element('attach').click();
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('chrome/composer/catalog', {}));
    await selectThread('one');
    const menu = element('addMenu');
    if (menu.classList.contains('hidden')) element('attach').click();
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('chrome/composer/catalog', { threadId: 'one' }));
    oldCatalog.resolve({ commands: [visualizeSkill] });
    await flush();
    expect(menu.querySelector('[aria-label="/visualize"]')).toBeNull();
    expect(menu.querySelector('[aria-label="/goal"]')).not.toBeNull();
  });

  it.each([['unsent', true], ['edited', false], ['unknown', false]] as const)(
    'restores the selected command only for an unchanged draft after an unsent attempt (%s)',
    async (outcome, restored) => {
      await mount({ catalog: () => ({ commands: [goalCommand] }) });
      const turn = deferred<unknown>();
      const request = mock.request.getMockImplementation()!;
      mock.request.mockImplementation((method, params) => method === 'turn/start' ? turn.promise : request(method, params));
      const prompt = element<HTMLTextAreaElement>('prompt');
      const chip = () => document.querySelector('#composerCatalogChip:not(.hidden)');
      const draft = 'Finish the report';

      element('attach').click();
      const option = () => document.querySelector<HTMLButtonElement>('#addMenu [aria-label="/goal"]');
      await vi.waitFor(() => expect(option()).not.toBeNull());
      option()!.click();
      prompt.value = draft;
      prompt.dispatchEvent(new Event('input'));
      element('send').click();
      await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.anything()));

      if (outcome === 'edited') {
        prompt.value = 'A different draft';
        prompt.dispatchEvent(new Event('input'));
        prompt.value = '';
        prompt.dispatchEvent(new Event('input'));
      }
      turn.reject(Object.assign(new Error('Send failed'), {
        requestSent: outcome === 'unknown',
        ...(restored ? { messageKey: 'composerGoalObjectiveTooLong' } : {}),
      }));
      await vi.waitFor(() => expect(element('error').classList.contains('hidden')).toBe(false));
      expect(prompt.value).toBe(restored ? draft : '');
      expect(Boolean(chip())).toBe(restored);
      if (restored) expect(element('error').textContent).toBe('The objective must be 16,000 characters or fewer.');
    },
  );

  it.each([
    ['openDelivery', { source: './reports/file.pdf' }],
    ['openMessageFile', { link: { sourceKind: 'markdown-uri', target: './reports/file.pdf' } }],
  ] as const)('scopes %s to the selected, subscribed chat during thread changes', async (operation, reference) => {
    await mount();
    await selectThread('one');
    const method = `chrome/thread/${operation}`;
    const open = (threadId: string) => 'source' in reference
      ? mock.openDelivery!(threadId, reference.source)
      : mock.openMessageFile!(threadId, reference.link);
    const pendingOpen = deferred<{ opened: boolean }>();
    const pendingThread = deferred<unknown>();
    const original = mock.request.getMockImplementation()!;
    mock.request.mockImplementation((name, params) => {
      if (name === method) return pendingOpen.promise;
      if (name === 'thread/resume' && params.threadId === 'two') return pendingThread.promise;
      return original(name, params);
    });
    const opening = open('one');
    expect(mock.request).toHaveBeenCalledWith(method, { threadId: 'one', ...reference });

    const session = element<HTMLSelectElement>('session');
    session.value = 'two';
    session.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('thread/resume', expect.objectContaining({ threadId: 'two' })));
    await open('one');
    await open('two');
    expect(mock.request.mock.calls.filter(([name]) => name === method)).toHaveLength(1);

    pendingOpen.reject(new Error('Private native error'));
    await expect(opening).resolves.toBeUndefined();
    pendingThread.resolve(await original('thread/resume', { threadId: 'two' }));
    await flush();
  });

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mock.questions.hasPending = false;
    mock.questionOptions = null;
  });
  afterEach(() => {
    window.dispatchEvent(new Event('unload'));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('groups conversations by time and workspace and keeps an older selection after refreshing', async () => {
    const activity = (daysAgo: number) => {
      const day = new Date();
      day.setHours(12, 0, 0, 0);
      day.setDate(day.getDate() - daysAgo);
      return Math.floor(day.getTime() / 1000);
    };
    const today = { id: 'one', name: 'Recent notes', cwd: 'E:\\Work\\Reports', updatedAt: activity(0) };
    const yesterday = { id: 'two', name: 'Draft outline', cwd: 'e:/work/reports/', updatedAt: activity(1) };
    const older = { id: 'old', name: 'Archive', cwd: 'E:/other/Reports', updatedAt: activity(45) };
    const writePreference = vi.fn();
    vi.stubGlobal('chrome', { storage: { local: { get: async () => ({}), set: writePreference } } });
    await mount({ threadList: ({ cursor, chrome }) => cursor
      ? { data: [older], nextCursor: null }
      : {
        data: [today, yesterday], nextCursor: 'older-page',
        chrome: { selectedThread: chrome?.selectedThreadId === older.id ? older : null },
      } });

    const toggle = element<HTMLButtonElement>('conversationToggle');
    const panel = element('conversationPanel');
    const groups = element('conversationGroups');
    const sessionRow = (id: string) => groups.querySelector<HTMLButtonElement>(`[data-thread-id="${id}"]`)!;
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect([...groups.querySelectorAll('.conversation-group-label')].map(label => label.textContent))
      .toEqual(['Today', 'Yesterday']);

    element<HTMLButtonElement>('conversationMore').click();
    await vi.waitFor(() => expect(sessionRow('old')).toBeTruthy());
    expect(mock.request).toHaveBeenCalledWith('thread/list', {
      sortKey: 'updated_at', chrome: { excludePendingFirstSend: true }, cursor: 'older-page',
    });
    expect(mock.request).not.toHaveBeenCalledWith('thread/resume', expect.anything());
    expect(groups.querySelector('[data-group="time:conversationEarlier"] .conversation-group-label')?.textContent)
      .toBe('Earlier');

    const workspaceMode = panel.querySelector<HTMLButtonElement>('[data-grouping="workspace"]')!;
    expect(workspaceMode.getAttribute('aria-label')).toBe('By workspace');
    expect(workspaceMode.textContent?.trim()).toBe('');
    workspaceMode.click();
    expect(writePreference).toHaveBeenCalledWith({ sidePanelConversationGrouping: 'workspace' });
    const workspaces = [...groups.querySelectorAll<HTMLDetailsElement>('details')];
    expect(workspaces.map(group => group.querySelector('summary')?.title)).toEqual([today.cwd, older.cwd]);
    expect(workspaces[0].querySelectorAll('.conversation-row')).toHaveLength(2);
    workspaces[1].querySelector('summary')!.click();
    expect(workspaces[1].open).toBe(true);
    sessionRow('old').click();
    await vi.waitFor(() => expect(element<HTMLSelectElement>('model').disabled).toBe(false));
    expect(element<HTMLSelectElement>('session').value).toBe('old');
    expect(toggle.textContent?.trim()).toBe('Archive');
    expect(mock.request).toHaveBeenCalledWith('thread/list', {
      sortKey: 'updated_at', chrome: { excludePendingFirstSend: true, selectedThreadId: 'old' },
    });
    expect(mock.request.mock.calls.filter(([method, params]) => method === 'thread/list' && params.cursor))
      .toHaveLength(1);
    expect(mock.request).toHaveBeenCalledWith('thread/resume', expect.objectContaining({ threadId: 'old' }));
    expect(panel.hidden).toBe(true);

    toggle.click();
    expect(sessionRow('old').getAttribute('aria-current')).toBe('true');
    const loadMore = element<HTMLButtonElement>('conversationMore');
    loadMore.focus();
    loadMore.click();
    await vi.waitFor(() => expect(loadMore.hidden).toBe(true));
    expect(groups.querySelectorAll('[data-thread-id="old"]')).toHaveLength(1);
    expect(document.activeElement).toBe(panel.querySelector('[data-grouping="workspace"]'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(toggle);
    toggle.click();
    const newChat = element<HTMLButtonElement>('conversationNew');
    expect(newChat.querySelector('span')?.textContent).toBe('New chat');
    newChat.click();
    await vi.waitFor(() => expect(element<HTMLSelectElement>('model').disabled).toBe(false));
    expect(toggle.textContent?.trim()).toBe('New chat');
  });

  it('boots the actual entry point and suspends questions until authoritative pending refresh succeeds', async () => {
    await mount();
    await selectThread('one');
    expect(mock.questions.setQuestions).toHaveBeenLastCalledWith('one', [question]);
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(false);

    const pending = deferred<{ questions: unknown[] }>();
    mock.request.mockImplementationOnce(() => pending.promise);
    mock.notify('chrome/questions/changed', { threadId: 'one' });
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(true);
    pending.resolve({ questions: [question] });
    await flush();
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(false);

    // Approval visibility takes priority even after a successful question refresh.
    element('approvals').classList.remove('hidden');
    await flush();
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(true);
    element('approvals').classList.add('hidden');
    await flush();
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(false);
  });

  it('blocks composer submission until the front dialog is resolved and preserves the draft', async () => {
    await mount();
    await selectThread('one');
    const dialog = element<HTMLDialogElement>('decisionDialog');
    const prompt = element<HTMLTextAreaElement>('prompt');
    prompt.value = 'Keep this draft';
    prompt.dispatchEvent(new Event('input'));
    mock.questions.hasPending = true;
    element('webConnectionCard').classList.remove('hidden');
    await flush();
    expect(dialog.open).toBe(false);
    const pending = deferred<{ questions: unknown[] }>();
    mock.request.mockImplementationOnce(() => pending.promise);
    mock.notify('chrome/questions/changed', { threadId: 'one' });
    expect(dialog.open).toBe(false);
    pending.resolve({ questions: [question] });
    await flush();

    element('approvals').classList.remove('hidden');
    await flush();
    expect(dialog.open).toBe(true);
    expect(dialog.dataset.owner).toBe('approval');
    expect(dialog.dispatchEvent(new Event('cancel', { cancelable: true }))).toBe(false);

    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    element<HTMLButtonElement>('send').click();
    expect(mock.request.mock.calls.some(([method]) => method === 'turn/start')).toBe(false);

    element('approvals').classList.add('hidden');
    await flush();
    expect(dialog.open).toBe(false);
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(false);
    mock.questions.hasPending = false;
    mock.notify('chrome/questions/changed', { threadId: 'one' });
    await flush();
    expect(dialog.open).toBe(true);
    expect(dialog.dataset.owner).toBe('website');

    element('webConnectionCard').classList.add('hidden');
    await flush();
    expect(dialog.open).toBe(false);
    expect(prompt.value).toBe('Keep this draft');
    element<HTMLInputElement>('includePage').checked = false;
    element<HTMLButtonElement>('send').click();
    await vi.waitFor(() => expect(
      mock.request.mock.calls.some(([method]) => method === 'turn/start'),
    ).toBe(true));
  });

  it('keeps questions suspended when a refresh fails and never manufactures an answer', async () => {
    await mount();
    await selectThread('one');
    mock.questions.setQuestions.mockClear();
    mock.questions.hasPending = true;
    element('webConnectionCard').classList.remove('hidden');
    await flush();
    const dialog = element<HTMLDialogElement>('decisionDialog');
    expect(dialog.open).toBe(false);
    mock.request.mockRejectedValueOnce(new Error('Pending snapshot unavailable'));
    mock.notify('chrome/questions/changed', { threadId: 'one' });
    await flush();
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(true);
    expect(mock.questions.setQuestions).not.toHaveBeenCalled();
    expect(element('error').textContent).toContain('Pending snapshot unavailable');
    expect(dialog.open).toBe(true);
    expect(dialog.dataset.owner).toBe('website');
    expect(mock.request.mock.calls.some(([method]) => method === 'chrome/questions/respond')).toBe(false);
  });

  it('keeps the connection versions visible after a failed chat refresh', async () => {
    await mount();
    vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.4.1' }) } });
    vi.stubGlobal('__BUNDLED_DESKTOP_VERSION__', 'v2026.11.23');
    mock.request.mockImplementationOnce(async () => {
      mock.notify('connection/failed', { code: 'APP_NOT_RUNNING' });
      throw Object.assign(new Error('Underlying discovery error'), { code: 'APP_NOT_RUNNING', stage: 'discovery' });
    });

    element<HTMLButtonElement>('refresh').click();
    await flush();

    expect(element('error').textContent).toContain('Chrome extension 2.4.1 · Bundled with desktop version v2026.11.23');
    expect(element('error').textContent).not.toContain('Underlying discovery error');
  });

  it.each(['switch', 'disconnect'] as const)('cannot revive an old list after %s', async action => {
    await mount();
    await selectThread('one');
    const pending = deferred<{ questions: unknown[] }>();
    mock.request.mockImplementationOnce(() => pending.promise);
    mock.notify('chrome/questions/changed', { threadId: 'one' });
    if (action === 'switch') await selectThread('two');
    else mock.notify('connection/closed', {});
    const calls = mock.questions.setQuestions.mock.calls.length;
    pending.resolve({ questions: [{ ...question, requestId: 'stale' }] });
    await flush();
    expect(mock.questions.setQuestions.mock.calls.length).toBe(calls);
    if (action === 'switch') expect(mock.questions.setQuestions).toHaveBeenLastCalledWith('two', [question]);
    else expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(true);
    expect(mock.request.mock.calls.some(([method]) => method === 'chrome/questions/respond')).toBe(false);
  });

  it('hides questions on Stop and rejects a stale form callback without answering or reopening it', async () => {
    await mount();
    await selectThread('one');
    mock.notify('turn/started', { threadId: 'one', turn: { id: 'running', status: 'inProgress' } });
    const clearing = mock.questions.clear.mock.calls.length;
    element<HTMLButtonElement>('send').click();
    await flush();
    expect(mock.questions.clear.mock.calls.length).toBeGreaterThan(clearing);
    expect(mock.request).toHaveBeenCalledWith('turn/interrupt', { threadId: 'one', turnId: 'running' });
    expect(mock.questions.setSuspended).toHaveBeenLastCalledWith(true);
    await expect(mock.questionOptions!.respond('one', 'ask_one', { behavior: 'cancel' })).rejects.toThrow();
    expect(mock.request.mock.calls.some(([method]) => method === 'chrome/questions/respond')).toBe(false);
    const snapshots = mock.questions.setQuestions.mock.calls.length;
    mock.notify('chrome/questions/changed', { threadId: 'one' });
    await flush();
    expect(mock.questions.setQuestions.mock.calls.length).toBe(snapshots);
  });

  it.each([
    ['click', 'accepted'], ['Enter', 'accepted'], ['click', 'known-unsent'], ['click', 'unknown'],
  ] as const)('sends edited text via %s after the website deadline (%s)', async (activation, outcome) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const threadId = 'website-draft';
      const receipt = {
        launchId: 'website-launch',
        receiptRevision: 1,
        request: { status: 'drafted' },
        execution: { status: 'not-started', executionSettled: false },
        output: { status: 'not-requested' },
      };
      const webRequest = vi.fn(async ({ type }: { type: string }) => {
        if (type === 'web-launch:panel:register') return {
          ok: true,
          envelope: {
            launchId: receipt.launchId, threadId,
            origin: 'https://business.invalid',
            prompt: 'Original text', mode: 'draft', result: 'none',
            permissionMode: 'ask', composeRevision: 1, expiresAt: Date.now() + 60_000,
            receipt,
          },
        };
        if (type === 'web-launch:launch:revise') return {
          ok: true, receipt: { ...receipt, receiptRevision: 2 }, internal: { composeRevision: 2 },
        };
        if (type === 'web-launch:launch:cancel') return {
          ok: true,
          receipt: { ...receipt, receiptRevision: 3, request: { status: 'expired' }, error: { code: 'EXPIRED' } },
          internal: { notSent: true },
        };
        return { ok: true };
      });
      vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
      vi.stubGlobal('chrome', {
        runtime: { getURL: extensionUrl, sendMessage: webRequest },
        tabs: { get: async () => ({ id: 31, windowId: 4 }) },
      });

      await mount();
      if (outcome !== 'accepted') {
        const originalRequest = mock.request.getMockImplementation()!;
        let rejectOnce = true;
        mock.request.mockImplementation((method, params) => {
          if (method === 'turn/start' && rejectOnce) {
            rejectOnce = false;
            return Promise.reject(Object.assign(new Error('Lost response'), {
              requestSent: outcome === 'known-unsent' ? false : undefined,
            }));
          }
          return originalRequest(method, params);
        });
      }
      const prompt = element<HTMLTextAreaElement>('prompt');
      const send = element<HTMLButtonElement>('send');
      await vi.waitFor(() => {
        expect(prompt.value).toBe('Original text');
        expect(send.disabled).toBe(false);
      });
      prompt.value = '/compact edited text';
      prompt.dispatchEvent(new Event('input'));
      await vi.waitFor(() => expect(send.disabled).toBe(false));
      await vi.advanceTimersByTimeAsync(60_001);

      expect(prompt.value).toBe('/compact edited text');
      expect(send.getAttribute('aria-label')).toBe('Send');
      expect(send.disabled).toBe(false);
      expect(element('webLaunchControls').hidden).toBe(true);
      expect(mock.request).not.toHaveBeenCalledWith('turn/start', expect.anything());

      if (activation === 'click') send.click();
      else prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
        threadId, input: [{ type: 'text', text: '/compact edited text' }],
        chrome: expect.objectContaining({ interpretSlashCommands: false }),
      })));
      expect(webRequest).toHaveBeenCalledWith(expect.objectContaining({
        type: 'web-launch:launch:cancel', reason: 'detached',
      }));
      expect(webRequest).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'web-launch:launch:submit' }));
      const turns = () => mock.request.mock.calls.filter(([method]) => method === 'turn/start');
      expect(turns()).toHaveLength(1);
      if (outcome === 'known-unsent') {
        await vi.waitFor(() => expect(prompt.value).toBe('/compact edited text'));
        send.click();
        await vi.waitFor(() => expect(turns()).toHaveLength(2));
      }
      for (const [, params] of turns()) {
        expect(params.chrome.interpretSlashCommands).toBe(false);
        expect(params.chrome).not.toHaveProperty('pageContext');
      }
      if (outcome === 'unknown') {
        await vi.waitFor(() => expect(send.disabled).toBe(true));
        const id = turns()[0][1].chrome.clientTurnId;
        mock.notify('chrome/thread/updated', {
          threadId,
          activeTurn: { id, status: 'completed', executionSettled: true },
        });
        prompt.value = '/tools';
        prompt.dispatchEvent(new Event('input'));
        await vi.waitFor(() => expect(send.disabled).toBe(false));
        send.click();
        await vi.waitFor(() => expect(turns()).toHaveLength(2));
        expect(turns()[1][1].chrome).not.toHaveProperty('interpretSlashCommands');
      }
    } finally {
      window.dispatchEvent(new Event('unload'));
      vi.useRealTimers();
    }
  });

  it.each(['click', 'Enter'])('uses %s to send a website draft before Stop targets the exact launch', async activation => {
    const threadId = 'website-draft';
    const receipt = {
      launchId: 'website-launch',
      receiptRevision: 1,
      request: { status: 'drafted' },
      execution: { status: 'not-started', executionSettled: false },
      output: { status: 'awaiting-consent' },
    };
    const pendingSubmit = deferred<{
      ok: boolean;
      receipt: typeof receipt;
      internal: { threadId: string; clientTurnId: string; nativeRunId: string };
    }>();
    const webRequest = vi.fn(async (request: { type: string }) => {
      if (request.type === 'web-launch:launch:submit') return pendingSubmit.promise;
      if (request.type === 'web-launch:launch:revise') return {
        ok: true,
        receipt: { ...receipt, receiptRevision: 2 },
        internal: { composeRevision: 2, permissionMode: 'ask' },
      };
      return { ok: true };
    });
    let receive = (_message: Record<string, unknown>) => {};
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: extensionUrl,
        sendMessage: webRequest,
        onMessage: {
          addListener: (listener: typeof receive) => { receive = listener; },
          removeListener: vi.fn(),
        },
      },
      tabs: { get: async () => ({ id: 31, windowId: 4 }) },
    });

    await mount();
    const hostRequest = mock.request.getMockImplementation()!;
    let acknowledged = false;
    mock.request.mockImplementation(async (method, params) => {
      const result = await hostRequest(method, params);
      if (method === 'thread/list' && (acknowledged || !params?.chrome?.excludePendingFirstSend))
        return { data: [...result.data, { id: threadId, name: 'Summarize these orders' }] };
      return result;
    });
    const registration = webRequest.mock.calls.find(([request]) => request.type === 'web-launch:panel:register')![0];
    receive({
      ...registration,
      type: 'web-launch:panel:event',
      envelope: {
        launchId: receipt.launchId,
        threadId,
        origin: 'https://business.invalid:8443',
        prompt: 'Summarize these orders',
        mode: 'draft',
        result: 'final',
        permissionMode: 'full',
        shareAllowed: false,
        automaticSendAllowed: false,
        requiresUnknownConfirmation: true,
        composeRevision: 1,
        expiresAt: Date.now() + 60_000,
        receipt,
      },
    });

    const prompt = element<HTMLTextAreaElement>('prompt');
    const send = element<HTMLButtonElement>('send');
    const permission = element<HTMLSelectElement>('permission');
    const select = element<HTMLSelectElement>('session');
    const visibleConversations = () => [...select.options].filter(option => !option.hidden).map(option => option.value);
    await vi.waitFor(() => {
      expect(prompt.value).toBe('Summarize these orders');
      expect(send.disabled).toBe(false);
    });
    expect(select.value).toBe(threadId);
    expect(select.selectedOptions[0].textContent).toBe('New chat');
    expect(visibleConversations()).not.toContain(threadId);
    const picker = element<HTMLButtonElement>('conversationToggle');
    expect(picker.textContent?.trim()).toBe('New chat');
    picker.click();
    expect(element('conversationPanel').hidden).toBe(false);
    expect(element('conversationGroups').querySelector(`[data-thread-id="${threadId}"]`)).toBeNull();
    picker.click();
    expect(document.getElementById('webLaunchCard')).toBeNull();
    expect(permission.value).toBe('full');
    expect(send.getAttribute('aria-label')).toBe('Send');
    expect(element('webLaunchControls').hidden).toBe(true);
    if (activation === 'click') send.click();
    else {
      const hostRequest = mock.request.getMockImplementation()!;
      mock.request.mockImplementation(async (method, params) => {
        const result = await hostRequest(method, params);
        return method === 'chrome/composer/options' ? { ...result, permissionMode: 'full' } : result;
      });
      permission.value = 'ask';
      permission.dispatchEvent(new Event('change', { bubbles: true }));
      expect(webRequest).toHaveBeenCalledWith(expect.objectContaining({
        type: 'web-launch:launch:revise', input: expect.objectContaining({ permissionMode: 'ask' }),
      }));
      element<HTMLButtonElement>('refresh').click();
      expect(send.disabled).toBe(true);
      await vi.waitFor(() => expect(send.disabled).toBe(false));
      expect(permission.value).toBe('ask');
      prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    await vi.waitFor(() => {
      expect(send.getAttribute('aria-label')).toBe('Stop');
      expect(send.disabled).toBe(false);
    });
    expect(select.selectedOptions[0].textContent).toBe('New chat');
    expect(visibleConversations()).not.toContain(threadId);
    expect(webRequest).toHaveBeenCalledWith(expect.objectContaining({
      type: 'web-launch:launch:submit', launchId: receipt.launchId,
      submission: 'confirmed', shareResult: true, confirmNewTask: true,
      input: expect.objectContaining({ permissionMode: activation === 'click' ? 'full' : 'ask' }),
    }));

    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(webRequest.mock.calls.filter(([request]) => request.type === 'web-launch:launch:stop')).toHaveLength(0);
    send.click();
    expect(webRequest).toHaveBeenCalledWith(expect.objectContaining({
      type: 'web-launch:launch:stop', launchId: receipt.launchId,
    }));
    acknowledged = true;
    pendingSubmit.resolve({
      ok: true,
      receipt: {
        ...receipt, receiptRevision: 3, request: { status: 'submitted' },
        execution: { status: 'running', executionSettled: false },
      },
      internal: { threadId, clientTurnId: 'turn', nativeRunId: 'native-run' },
    });
    await vi.waitFor(() => expect(visibleConversations()).toContain(threadId));
    expect(select.value).toBe(threadId);
    expect(select.selectedOptions[0].textContent).toBe('Summarize these orders');
    expect(webRequest.mock.calls.filter(([request]) => request.type === 'web-launch:launch:submit')).toHaveLength(1);
    expect(mock.request.mock.calls.filter(([method]) => method === 'turn/start' || method === 'turn/interrupt')).toHaveLength(0);
  });

  it.each(['switch', 'reload'] as const)(
    'never collects a sibling tab and revalidates the captured page on %s',
    async action => {
      const tab = { id: 31, windowId: 4, title: 'Orders', url: 'https://orders.invalid/' };
      const sibling = { id: 32, windowId: 4, title: 'Private', url: 'https://private.invalid/' };
      let activeTab = tab;
      const text = { title: tab.title, url: tab.url, selectedText: '', pageText: 'Order 31' };
      const page = deferred<Array<{ documentId: string; result: typeof text }>>();
      let activeDocumentId = 'initial-document';
      const executeScript = vi.fn<() => Promise<Array<{ documentId: string; result: typeof text | string }>>>(async () =>
        [{ documentId: activeDocumentId, result: tab.url }],
      )
        .mockImplementationOnce(() => page.promise);
      const query = vi.fn(async () => [activeTab]);
      vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
      vi.stubGlobal('chrome', {
        runtime: { getURL: extensionUrl },
        scripting: { executeScript },
        tabs: {
          get: vi.fn(async (tabId: number) => tabId === tab.id ? tab : sibling),
          query,
        },
      });
      await mount();
      const startedThread = { thread: { id: 'created', cwd: 'E:/selected folder', name: 'Created' } };
      const preparingThread = deferred<typeof startedThread>();
      if (action === 'reload') mock.request.mockImplementationOnce(() => preparingThread.promise);
      else await selectThread('one');
      sendPromptWithPageContext();

      activeTab = sibling;
      await vi.waitFor(() => expect(executeScript).toHaveBeenCalledWith(
        expect.objectContaining({ target: { tabId: tab.id } }),
      ));
      page.resolve([{ documentId: 'initial-document', result: text }]);
      if (action === 'reload') {
        await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('thread/start', expect.anything()));
        // The tab retained its URL while the first product thread was being started.
        activeDocumentId = 'reloaded-document';
        preparingThread.resolve(startedThread);
      }

      const turn = () => mock.request.mock.calls.find(([method]) => method === 'turn/start')?.[1];
      await vi.waitFor(() => expect(turn()).toMatchObject({ threadId: action === 'reload' ? 'created' : 'one' }));
      expect(query).not.toHaveBeenCalled();
      expect(executeScript.mock.calls).toHaveLength(2);
      expect(executeScript).toHaveBeenLastCalledWith(expect.objectContaining({ target: { tabId: tab.id } }));
      if (action === 'reload') expect(turn().chrome).not.toHaveProperty('pageContext');
      else expect(turn().chrome.pageContext).toEqual(text);
    },
  );

  it('sends the bound restricted page title and URL when scripting is blocked', async () => {
    const tab = { id: 31, windowId: 4, title: 'Downloads', url: 'chrome://downloads/' };
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl },
      scripting: { executeScript: vi.fn().mockRejectedValue(new Error('Restricted Chrome page')) },
      tabs: { get: vi.fn().mockResolvedValue(tab) },
    });
    await mount();
    await selectThread('one');
    sendPromptWithPageContext();

    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
      threadId: 'one',
      chrome: expect.objectContaining({
        pageContext: { title: tab.title, url: tab.url, pageText: '', selectedText: '' },
      }),
    })));
  });

  it.each(['stay', 'switch'] as const)('continues the selected chat on the new tab and can %s during capture', async action => {
    const tab = { id: 32, windowId: 4, title: 'New page', url: 'https://new-page.invalid/' };
    const sibling = { id: 33, windowId: 4, title: 'Private', url: 'https://private.invalid/' };
    let activeTab = tab;
    let activate: (info: { tabId: number; windowId: number }) => void = () => {};
    const query = vi.fn(async (_filter: { active: boolean; windowId: number }) => [activeTab]);
    const snapshot = { title: tab.title, url: tab.url, selectedText: '', pageText: 'New page content' };
    const executeScript = vi.fn()
      .mockResolvedValueOnce([{ documentId: 'document', result: snapshot }])
      .mockResolvedValueOnce([{ documentId: 'document', result: tab.url }]);
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, sendMessage: vi.fn(async ({ type, windowId }) =>
        type === 'side-panel:take-continuation' && windowId === 4
          ? { ok: true, continuation: { selection: 'one', includePage: true } }
          : { ok: true }) },
      sidePanel: { close: vi.fn(), onClosed: { addListener: vi.fn() } },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 4 }) },
      scripting: { executeScript },
      tabs: {
        query,
        onActivated: {
          addListener: (listener: typeof activate) => { activate = listener; },
          removeListener: vi.fn(),
        },
      },
    });

    await mount({ beforeThreadList: flush });
    expect(element<HTMLSelectElement>('session').value).toBe('one');
    expect(element<HTMLInputElement>('includePage').checked).toBe(true);
    const toggle = element<HTMLButtonElement>('panelScope');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-description')).toBe('All tabs in this window · Switch to current tab only');
    sendPromptWithPageContext();
    activate({ tabId: 100, windowId: 8 });
    if (action === 'switch') {
      activeTab = sibling;
      activate({ tabId: sibling.id, windowId: sibling.windowId });
    }

    const sent = () => mock.request.mock.calls.find(([method]) => method === 'turn/start')?.[1];
    await vi.waitFor(() => expect(sent()).toMatchObject({ threadId: 'one' }));
    expect(query.mock.calls.every(([filter]) =>
      Object.keys(filter).length === 2 && filter.active && filter.windowId === tab.windowId,
    )).toBe(true);
    if (action === 'switch') {
      expect(sent().chrome).not.toHaveProperty('pageContext');
      expect(executeScript).not.toHaveBeenCalled();
    } else {
      expect(sent().chrome.pageContext).toEqual(snapshot);
      expect(executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: tab.id } }));
    }
  });

  it('keeps the draft usable while enabling global mode on the original tab', async () => {
    const switching = deferred<{ ok: boolean }>();
    const browserRequest = vi.fn(({ type }: { type: string }) =>
      type === 'side-panel:switch-scope' ? switching.promise : Promise.resolve({ ok: true }));
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, sendMessage: browserRequest },
      sidePanel: { close: vi.fn(), onClosed: { addListener: vi.fn() } },
      tabs: { get: vi.fn().mockResolvedValue({ id: 31, windowId: 4 }) },
    });
    await mount();
    const permission = element<HTMLSelectElement>('permission');
    const toggle = element<HTMLButtonElement>('panelScope');
    const prompt = element<HTMLTextAreaElement>('prompt');
    element<HTMLInputElement>('includePage').checked = false;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-description')).toBe('Current tab only · Switch to all tabs');
    permission.value = 'ask';
    permission.dispatchEvent(new Event('change'));
    prompt.value = 'Keep this draft';
    prompt.dispatchEvent(new Event('input'));
    mock.request.mockClear();

    toggle.click();

    expect(browserRequest).toHaveBeenCalledWith({
      type: 'side-panel:switch-scope', windowId: 4, tabId: 31,
      global: true, selection: '', includePage: false,
    });
    expect(prompt.readOnly).toBe(false);
    expect(element<HTMLButtonElement>('send').disabled).toBe(false);
    expect(toggle.disabled).toBe(true);
    switching.resolve({ ok: true });
    await flush();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-description')).toBe('All tabs in this window · Switch to current tab only');
    toggle.click();
    await flush();

    expect(browserRequest).toHaveBeenCalledWith({ type: 'side-panel:switch-scope', windowId: 4, tabId: 31, global: false });
    expect(prompt.value).toBe('Keep this draft');
    expect(permission.value).toBe('ask');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(element('error').classList.contains('hidden')).toBe(true);
    expect(mock.request).not.toHaveBeenCalled();
  });

  it.each(['response', 'compaction'] as const)('switches to the active tab panel with another conversation’s %s pending', async previousWork => {
    const completed = deferred<{ ok: boolean }>();
    const browserRequest = vi.fn(async ({ type }: { type: string }) => {
      if (type === 'side-panel:switch-scope') return { ok: true, followSwitchId: 'follow' };
      if (type === 'side-panel:wait-follow-switch') return completed.promise;
      return { ok: true };
    });
    const setOptions = vi.fn(async () => {});
    const open = vi.fn(async () => {});
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, sendMessage: browserRequest },
      sidePanel: { close: vi.fn(), onClosed: { addListener: vi.fn() }, setOptions, open },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 4 }) },
      tabs: { query: vi.fn().mockResolvedValue([{ id: 31, windowId: 4 }]) },
    });
    await mount();
    await selectThread('one');
    const prompt = element<HTMLTextAreaElement>('prompt');
    if (previousWork === 'response') {
      mock.notify('turn/started', { threadId: 'one', turn: { id: 'previous-run', status: 'inProgress' } });
    } else {
      const initial = mock.request.getMockImplementation()!;
      mock.request.mockImplementation((method, params) =>
        method === 'chrome/thread/compact' || method === 'chrome/thread/compaction/status'
          ? Promise.resolve({ operationId: params.operationId, status: 'pending' })
          : initial(method, params),
      );
      prompt.value = '/compact';
      prompt.dispatchEvent(new Event('input'));
      element('send').click();
      await vi.waitFor(() => expect(prompt.value).toBe(''));
    }
    await selectThread('two');
    const toggle = element<HTMLButtonElement>('panelScope');

    prompt.value = 'Unsent draft';
    toggle.click();
    expect(open).not.toHaveBeenCalled();
    expect(prompt.value).toBe('Unsent draft');
    expect(element('error').textContent).toContain('handle your draft');

    prompt.value = '';
    toggle.click();
    await flush();
    expect(browserRequest).toHaveBeenCalledWith({
      type: 'side-panel:switch-scope', windowId: 4, tabId: 31, global: false,
      selection: 'two', includePage: true,
    });
    expect(setOptions).toHaveBeenCalledWith({ tabId: 31, path: 'sidepanel.html?tabId=31', enabled: true });
    expect(open).toHaveBeenCalledWith({ tabId: 31, windowId: 4 });
    expect(setOptions).toHaveBeenCalledBefore(open);
    expect(prompt.readOnly).toBe(true);
    completed.resolve({ ok: true });
    await flush();
    expect(prompt.readOnly).toBe(false);
  });

  it.each(['unconfirmed', 'rejected', 'other window', 'changed context'] as const)('handles %s during a mode switch', async outcome => {
    const result = deferred<{ ok: false; code?: string } | { ok: true; followSwitchId: string }>();
    const browserRequest = vi.fn(async ({ type }: { type: string }) =>
      type === SidePanelMessage.SwitchScope ? result.promise : { ok: true });
    const open = vi.fn();
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, sendMessage: browserRequest },
      sidePanel: { open, close: vi.fn(), onClosed: { addListener: vi.fn() } },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 4 }) },
      tabs: { query: vi.fn().mockResolvedValue([{ id: 31, windowId: 4 }]) },
    });
    await mount();

    const toggle = element<HTMLButtonElement>('panelScope');
    const prompt = element<HTMLTextAreaElement>('prompt');
    toggle.click();
    expect(browserRequest).toHaveBeenCalledWith(expect.objectContaining({ type: SidePanelMessage.SwitchScope }));
    expect(prompt.readOnly).toBe(false);
    if (outcome === 'changed context') {
      element<HTMLInputElement>('includePage').click();
      result.resolve({ ok: true, followSwitchId: 'follow' });
    } else if (outcome === 'rejected') result.reject(new Error('Chrome did not respond'));
    else result.resolve({ ok: false, ...(outcome === 'other window' && { code: PanelScopeError.OtherWindow }) });

    await vi.waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    const error = element('error');
    if (outcome === 'other window') expect(error.textContent).toContain('other Chrome window');
    else expect(error.textContent).toBe('');
    expect(open).not.toHaveBeenCalled();
    if (outcome === 'changed context') expect(browserRequest).toHaveBeenCalledWith(expect.objectContaining({
      type: SidePanelMessage.CancelFollowSwitch,
      followSwitchId: 'follow',
    }));
  });

  it('keeps a reserved global panel locked if it becomes visible before the mode commits', async () => {
    const onMessage = { addListener: vi.fn(), removeListener: vi.fn() };
    const sendMessage = vi.fn().mockResolvedValue({ ok: true });
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html'));
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.stubGlobal('chrome', {
      runtime: { id: 'test-extension', getURL: extensionUrl, sendMessage, onMessage },
      sidePanel: { close: vi.fn(), onClosed: { addListener: vi.fn() } },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 4 }) },
      tabs: { query: vi.fn().mockResolvedValue([{ id: 31, windowId: 4 }]) },
    });
    await mount();
    const sender = { id: 'test-extension', url: extensionUrl('background.js') };
    const reply = vi.fn();
    const deliver = (message: Record<string, unknown>) => {
      for (const [listener] of onMessage.addListener.mock.calls) listener({ windowId: 4, ...message }, sender, reply);
    };
    const prompt = element<HTMLTextAreaElement>('prompt');
    const toggle = element<HTMLButtonElement>('panelScope');

    deliver({ type: 'side-panel:reserve-cached-global', releaseId: 'current', expiresAt: Date.now() + 5000 });
    expect(reply).toHaveBeenCalledWith({ canRelease: true });
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    deliver({ type: 'side-panel:release-cached-global', releaseId: 'stale' });
    expect(prompt.readOnly).toBe(true);
    expect(toggle.disabled).toBe(true);

    deliver({ type: 'side-panel:release-cached-global', releaseId: 'current' });
    expect(prompt.readOnly).toBe(false);
    expect(toggle.disabled).toBe(false);
  });

  it('resumes the previous conversation in the replacement tab panel', async () => {
    const browserRequest = vi.fn(async ({ type }: { type: string }) =>
      type === 'side-panel:take-continuation'
        ? { ok: true, continuation: { selection: 'one', includePage: false } }
        : { ok: true });
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, sendMessage: browserRequest },
      sidePanel: { close: vi.fn(), onClosed: { addListener: vi.fn() } },
      tabs: { get: vi.fn().mockResolvedValue({ id: 31, windowId: 4 }) },
    });
    await mount({ beforeThreadList: flush });
    expect(browserRequest).toHaveBeenCalledWith({ type: 'side-panel:take-continuation', windowId: 4, tabId: 31 });
    expect(element<HTMLSelectElement>('session').value).toBe('one');
    expect(element<HTMLInputElement>('includePage').checked).toBe(false);
    expect(mock.request).toHaveBeenCalledWith('thread/resume', expect.objectContaining({ threadId: 'one' }));
  });

  it.each(['failed', 'pending reply', 'pending window'] as const)('can chat on open with %s scope recovery', async state => {
    const continuation = deferred<{ ok: true; continuation: { selection: string; includePage: boolean } }>();
    const browserRequest = vi.fn(async ({ type }: { type: string }) =>
      type === SidePanelMessage.TakeContinuation && state === 'pending reply' ? continuation.promise : { ok: false });
    const tab = { id: 31, windowId: 4 };
    const pendingTab = deferred<typeof tab>();
    const getTab = vi.fn(async () => state === 'pending window' ? pendingTab.promise : tab);
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, sendMessage: browserRequest },
      sidePanel: { close: vi.fn(), onClosed: { addListener: vi.fn() } },
      tabs: { get: getTab },
    });
    await mount();
    if (state !== 'pending window') {
      expect(browserRequest).toHaveBeenCalledWith({ type: SidePanelMessage.TakeContinuation, windowId: 4, tabId: 31 });
    }
    const startupTabReads = getTab.mock.calls.length;

    expect(element<HTMLSelectElement>('model').disabled).toBe(false);
    expect(element('error').classList.contains('hidden')).toBe(true);
    await selectThread('two');
    const prompt = element<HTMLTextAreaElement>('prompt');
    prompt.value = 'Chat after opening the side panel';
    prompt.dispatchEvent(new Event('input'));
    element<HTMLButtonElement>('send').click();
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
      threadId: 'two',
    })));
    if (state === 'pending reply') {
      continuation.resolve({ ok: true, continuation: { selection: 'one', includePage: false } });
      await flush();
      expect(element<HTMLSelectElement>('session').value).toBe('two');
      expect(element<HTMLInputElement>('includePage').checked).toBe(true);
    }
    if (state === 'pending window') {
      expect(getTab).toHaveBeenCalledTimes(startupTabReads);
      pendingTab.resolve(tab);
      await vi.waitFor(() => expect(element<HTMLButtonElement>('panelScope').disabled).toBe(false));
      expect(browserRequest).not.toHaveBeenCalledWith(expect.objectContaining({ type: SidePanelMessage.TakeContinuation }));
    }
  });

  it('continues and sends in a global panel while its preference and active tab are loading', async () => {
    const preference = deferred<Record<string, unknown>>();
    const activeTabs = deferred<{ id: number; windowId: number }[]>();
    const query = vi.fn(() => activeTabs.promise);
    const browserRequest = vi.fn(async () => ({ ok: true, continuation: { selection: 'one', includePage: true } }));
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, sendMessage: browserRequest },
      sidePanel: { close: vi.fn(), onClosed: { addListener: vi.fn() } },
      storage: { session: { get: () => preference.promise } },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 4 }) },
      tabs: { query },
    });

    await mount({ beforeThreadList: flush });
    expect(browserRequest).toHaveBeenCalledWith({ type: SidePanelMessage.TakeContinuation, windowId: 4 });
    expect(element<HTMLButtonElement>('panelScope').disabled).toBe(true);
    sendPromptWithPageContext();
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
      threadId: 'one',
    })));
    expect(query).toHaveBeenCalledExactlyOnceWith({ active: true, windowId: 4 });

    preference.resolve({});
    activeTabs.resolve([{ id: 31, windowId: 4 }]);
    await vi.waitFor(() => expect(element<HTMLButtonElement>('panelScope').disabled).toBe(false));
  });

  it('shows an attachment-only user bubble before a new chat is created', async () => {
    await mount();
    const attachment = {
      name: 'report.txt',
      type: 'text/plain',
      size: 1,
      arrayBuffer: async () => Uint8Array.of(65).buffer,
    };
    const files = element<HTMLInputElement>('fileInput');
    Object.defineProperty(files, 'files', { value: [attachment] });
    files.dispatchEvent(new Event('change'));
    const send = element<HTMLButtonElement>('send');
    await vi.waitFor(() => expect(send.disabled).toBe(false));

    const hostRequest = mock.request.getMockImplementation()!;
    const threadStart = deferred<{ thread: { id: string } }>();
    mock.request.mockImplementation((method, params) =>
      method === 'thread/start' ? threadStart.promise : hostRequest(method, params),
    );
    element<HTMLInputElement>('includePage').checked = false;
    send.click();

    const rawMessage = {
      role: 'user',
      content: [
        { type: 'text', text: '' },
        { type: 'attachment', attachment: {
          kind: 'document', label: 'report.txt', url: 'data:text/plain;base64,QQ==',
        } },
      ],
    };
    const timestampMs = mock.renderMessages.mock.lastCall?.[0][0].display?.timestampMs;
    expect(timestampMs).toEqual(expect.any(Number));
    const bubble = { role: 'user', text: '', rawMessage, display: { timestampMs } };
    expect(mock.renderMessages).toHaveBeenLastCalledWith([bubble], '');
    expect(mock.startStream).not.toHaveBeenCalled();
    threadStart.resolve({ thread: { id: 'created' } });
    await vi.waitFor(() => expect(mock.startStream).toHaveBeenCalledWith('', rawMessage, expect.any(String), timestampMs));
    expect(mock.renderMessages).toHaveBeenCalledWith([bubble], 'created');
  });

  it('releases the running tab grant when the side panel unsubscribes from its conversation', async () => {
    const disconnect = vi.fn();
    let reply: (message: unknown) => void;
    const port = {
      disconnect,
      onDisconnect: { addListener: vi.fn() },
      onMessage: { addListener: (listener: typeof reply) => { reply = listener; } },
      postMessage: ({ id }: { id: string }) => reply({ id, response: { ok: true, grant: 'tab-grant' } }),
    };
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl, connect: () => port },
      tabs: { get: async () => ({ id: 31, windowId: 4 }) },
    });
    await mount();
    await selectThread('one');
    const prompt = element<HTMLTextAreaElement>('prompt');
    prompt.value = 'Click the first control';
    prompt.dispatchEvent(new Event('input'));
    element<HTMLButtonElement>('send').click();
    await vi.waitFor(() => {
      expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
        threadId: 'one', chrome: expect.objectContaining({ browserGrant: 'tab-grant' }),
      }));
      expect(element<HTMLSelectElement>('session').disabled).toBe(false);
    });
    expect(disconnect).not.toHaveBeenCalled();
    await selectThread('two');
    expect(mock.request).toHaveBeenCalledWith('thread/unsubscribe', { threadId: 'one' });
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('collects visible text and selection without requesting additional Chrome permissions', async () => {
    const tab = { id: 31, windowId: 4, title: 'Orders', url: window.location.href };
    const requestPermission = vi.fn().mockResolvedValue(true);
    const executeScript = vi.fn(async ({ func }: { func: () => unknown }) => [
      { documentId: 'current-document', result: func() },
    ]);
    vi.spyOn(document, 'URL', 'get').mockReturnValue(extensionUrl('sidepanel.html?tabId=31'));
    vi.stubGlobal('chrome', {
      runtime: { getURL: extensionUrl },
      permissions: { request: requestPermission },
      scripting: { executeScript },
      tabs: { get: vi.fn().mockResolvedValue(tab) },
    });
    await mount();
    await selectThread('one');
    document.title = tab.title;
    const heading = 'Orders queue\n\n';
    const main = element('messages');
    main.innerText = 'Orders\t  queue\n\n\n' + 'x'.repeat(24000);
    const selection = 's'.repeat(16000);
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => selection + 'outside the selection limit',
    } as Selection);
    sendPromptWithPageContext();

    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
      threadId: 'one',
      chrome: expect.objectContaining({
        pageContext: {
          title: tab.title,
          url: tab.url,
          pageText: heading + 'x'.repeat(24000 - heading.length),
          selectedText: selection,
        },
      }),
    })));
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('preserves an explicit lower permission when refreshing an unsent ordinary draft', async () => {
    await mount();
    const permission = element<HTMLSelectElement>('permission');
    const prompt = element<HTMLTextAreaElement>('prompt');
    expect(permission.value).toBe('full');
    permission.value = 'ask';
    permission.dispatchEvent(new Event('change'));
    prompt.value = 'Check this ordinary draft';
    prompt.dispatchEvent(new Event('input'));
    element<HTMLInputElement>('includePage').checked = false;

    mock.request.mockClear();
    element<HTMLButtonElement>('refresh').click();
    await vi.waitFor(() => {
      expect(mock.request).toHaveBeenCalledWith('chrome/composer/options', {});
      expect(permission.disabled).toBe(false);
    });
    expect(permission.value).toBe('ask');
    element<HTMLButtonElement>('send').click();
    await vi.waitFor(() => expect(mock.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
      chrome: expect.objectContaining({ permissionMode: 'ask' }),
    })));
  });

  it('carries a human-selected draft folder and its token into thread/start only', async () => {
    await mount();
    const attach = vi.spyOn(element<HTMLInputElement>('fileInput'), 'click');
    element<HTMLButtonElement>('attach').click();
    expect(element('addMenu').classList.contains('hidden')).toBe(false);
    element<HTMLButtonElement>('attachFiles').click();
    expect(attach).toHaveBeenCalledOnce();
    element<HTMLButtonElement>('attach').click();
    element<HTMLButtonElement>('workspace').querySelector<HTMLButtonElement>('.workspace-button')!.click();
    expect(element('addMenu').classList.contains('hidden')).toBe(true);
    document.querySelector<HTMLButtonElement>('.workspace-popover button')!.click();
    await flush();
    const selection = mock.request.mock.calls.find(([method]) => method === 'chrome/workspace/select')![1];
    expect(selection).toEqual({ draftId: expect.any(String) });
    element<HTMLInputElement>('includePage').checked = false;
    const prompt = element<HTMLTextAreaElement>('prompt');
    prompt.value = 'Work in this folder';
    prompt.dispatchEvent(new Event('input'));
    element<HTMLButtonElement>('send').click();
    await vi.waitFor(() => expect(mock.request.mock.calls.some(([method]) => method === 'turn/start')).toBe(true));
    expect(mock.request).toHaveBeenCalledWith('thread/start', {
      cwd: 'E:/selected folder', chrome: { title: 'Work in this folder',
        workspaceSelectionToken: 'chosen-once', draftId: selection.draftId },
    });
    const turn = mock.request.mock.calls.find(([method]) => method === 'turn/start')![1];
    expect(turn).not.toHaveProperty('cwd');
    expect(turn.chrome).not.toHaveProperty('workspaceSelectionToken');
  });
});
