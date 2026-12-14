// @vitest-environment jsdom
import {
  MemoryIndexHealth,
  type MemoryIndexStatus,
  type MemorySearchResult,
} from '@shared/openclaw/memory';
import {
  MemoryLibrary,
  type MemoryLibraryBrowse,
  type MemoryLibraryDetail,
  type MemoryLibraryEntry,
  type MemoryLibraryResult,
} from '@shared/openclaw/memoryLibrary';
import type { ExtensionChangedEvent } from '@shared/plugins/extensions';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import MemoryView from './MemoryView';

vi.mock('@/app/shell/startup/routing/useEngineReadiness', () => ({
  getEngineReadinessSnapshot: () => ({ ready: true }),
  subscribeEngineReadiness: () => () => undefined,
}));
vi.mock('@/app/shell/window/WindowHeader', () => ({ default: () => null }));
vi.mock('@/services/i18n', () => ({
  i18nService: { t: (key: string) => key, getLanguage: () => 'en' },
}));
afterEach(cleanup);

interface ExtensionCatalog {
  success: boolean;
  extensions: Array<{ id: string; enabled: boolean }>;
}

const enabledMemoryPlugins = [
  { id: 'knowledge', enabled: true },
  { id: 'memory-wiki', enabled: true },
];

function mount(
  searchResult: MemorySearchResult = { success: true, hits: [] },
  index: MemoryIndexStatus = {
    available: true,
    dirty: false,
    chunks: 7,
    health: MemoryIndexHealth.KeywordOnly,
  },
  extensionCatalog: Promise<ExtensionCatalog> = Promise.resolve({
    success: true,
    extensions: enabledMemoryPlugins,
  }),
) {
  const memory = {
    getOverview: vi.fn().mockResolvedValue({
      success: true,
      overview: {
        documents: [],
        counts: { total: 0, longTerm: 0, daily: 0 },
        index: { available: false, dirty: false, loading: true },
      },
    }),
    getIndexStatus: vi.fn().mockResolvedValue({
      success: true,
      index,
    }),
    search: vi.fn().mockResolvedValue(searchResult),
    getDocument: vi.fn(),
    browseLibrary: vi
      .fn<typeof window.electron.openclaw.memory.browseLibrary>()
      .mockResolvedValue({ status: 'unavailable' }),
    readLibraryEntry: vi
      .fn<typeof window.electron.openclaw.memory.readLibraryEntry>()
      .mockResolvedValue({ status: 'missing' }),
  };
  const listeners = new Set<(event: ExtensionChangedEvent) => void>();
  const extensions = {
    list: vi.fn().mockReturnValue(extensionCatalog),
    onChanged(listener: (event: ExtensionChangedEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      agents: {
        list: vi.fn().mockResolvedValue([
          { id: 'main', name: 'main' },
          { id: 'research', name: 'Research' },
        ]),
      },
      extensions,
      openclaw: { memory },
    },
  });
  render(<MemoryView isSidebarCollapsed={false} onToggleSidebar={vi.fn()} onNewChat={vi.fn()} />);
  return {
    ...memory,
    listExtensions: extensions.list,
    changeExtension(extensionId: string, enabled: boolean) {
      for (const listener of listeners) listener({ extensionId, enabled });
    },
  };
}

async function search() {
  await screen.findByText('memoryIndexKeywordOnly');
  fireEvent.change(screen.getByPlaceholderText('memorySearchPlaceholder'), {
    target: { value: 'preferences' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'memorySearchAction' }));
}

test('shows keyword-only health instead of semantic readiness', async () => {
  mount();
  await screen.findByText('memoryIndexKeywordOnly');
  expect(screen.queryByText('memoryIndexReady')).toBeNull();
});

test('distinguishes an incomplete search from no matches even without a provider warning', async () => {
  mount({ success: true, hits: [], coverage: 'partial' });
  await search();
  await screen.findByText('memorySearchPartial');
  expect(screen.queryByText('memorySearchEmpty')).toBeNull();
});

test('retains session snippets without enabling unsupported file reads', async () => {
  const memory = mount({
    success: true,
    hits: [
      {
        label: 'sessions/test.jsonl',
        source: 'sessions',
        snippet: 'Remembered preference',
        startLine: 1,
        endLine: 2,
        score: 0.7,
      },
    ],
  });
  await search();
  const hit = await screen.findByRole('button', { name: /Remembered preference/ });
  expect(hit.hasAttribute('disabled')).toBe(true);
  fireEvent.click(hit);
  expect(memory.getDocument).not.toHaveBeenCalled();
  expect(screen.getByText(/memorySourceSession/)).toBeTruthy();
});

test('shows provider health without fabricating an indexed chunk count', async () => {
  mount(undefined, {
    available: true,
    dirty: false,
    health: MemoryIndexHealth.ProviderReady,
    providerId: 'provider-fixture',
  });
  await screen.findByText('memoryProviderReady');
  expect(screen.getByText(/provider-fixture/)).toBeTruthy();
  expect(screen.queryByText('memoryStatChunks')).toBeNull();
});

test('opens a local memory file using the validated preview path', async () => {
  const memory = mount({
    success: true,
    hits: [{ label: 'Remembered preference', documentPath: 'MEMORY.md', snippet: 'Preference' }],
  });
  memory.getDocument.mockResolvedValue({ success: false });
  await search();
  fireEvent.click(await screen.findByRole('button', { name: /Remembered preference/ }));
  await waitFor(() => expect(memory.getDocument).toHaveBeenCalledWith('MEMORY.md', 'main'));
});

test('describes complete stored vectors without asserting live semantic readiness', async () => {
  mount(undefined, { available: true, dirty: false, health: MemoryIndexHealth.Indexed });
  await screen.findByText('memoryIndexStored');
  expect(screen.queryByText('memoryIndexReady')).toBeNull();
  expect(screen.queryByText('memoryIndexUnknown')).toBeNull();
});

test('scopes overview, status and search to the selected assistant', async () => {
  const memory = mount();
  await screen.findByRole('option', { name: 'Research' });
  fireEvent.change(screen.getByRole('combobox', { name: 'memoryAssistant' }), {
    target: { value: 'research' },
  });
  await waitFor(() => expect(memory.getOverview).toHaveBeenCalledWith('research'));
  await waitFor(() => expect(memory.getIndexStatus).toHaveBeenCalledWith('research'));
  await search();
  await waitFor(() => expect(memory.search).toHaveBeenCalledWith('preferences', 'research'));
});

test('discards pending search results when switching assistants', async () => {
  const memory = mount();
  let finish!: (result: MemorySearchResult) => void;
  memory.search.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await search();
  await screen.findByRole('option', { name: 'Research' });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'research' } });
  await waitFor(() => expect(memory.getOverview).toHaveBeenCalledWith('research'));
  await act(async () =>
    finish({
      success: true,
      hits: [
        { label: 'MEMORY.md', snippet: 'Old assistant secret', startLine: 1, endLine: 1, score: 1 },
      ],
    }),
  );
  expect(screen.queryByText('Old assistant secret')).toBeNull();
  expect((screen.getByPlaceholderText('memorySearchPlaceholder') as HTMLInputElement).value).toBe(
    '',
  );
});

const decision: MemoryLibraryEntry = { id: 'record-1', title: 'Database choice', kind: 'decision' };
const review: MemoryLibraryEntry = { id: 'record-2', title: 'Review timeline', kind: 'page' };

function list(
  entries: MemoryLibraryEntry[],
  scope?: string,
): MemoryLibraryResult<MemoryLibraryBrowse> {
  return { status: 'ready', data: { entries, scope } };
}

function record(entry: MemoryLibraryEntry, body: string): MemoryLibraryResult<MemoryLibraryDetail> {
  return { status: 'ready', data: { entry, body } };
}

async function openLibrary(tabLabel: string) {
  fireEvent.click(await screen.findByRole('button', { name: tabLabel }));
}

async function selectEntry(entry: MemoryLibraryEntry) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(entry.title) }));
}

test('shows only positively enabled library tabs and applies changes without another catalog read', async () => {
  let finish!: (catalog: ExtensionCatalog) => void;
  const catalog = new Promise<ExtensionCatalog>(resolve => {
    finish = resolve;
  });
  const memory = mount(undefined, undefined, catalog);
  expect(screen.queryByRole('button', { name: 'memoryKnowledgeTab' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'memoryWikiTab' })).toBeNull();

  act(() => memory.changeExtension('knowledge', false));
  await act(async () => finish({ success: true, extensions: enabledMemoryPlugins }));
  expect(screen.queryByRole('button', { name: 'memoryKnowledgeTab' })).toBeNull();
  expect(screen.getByRole('button', { name: 'memoryWikiTab' })).toBeTruthy();

  act(() => {
    memory.changeExtension('memory-wiki', false);
    memory.changeExtension('knowledge', true);
  });
  expect(screen.getByRole('button', { name: 'memoryKnowledgeTab' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'memoryWikiTab' })).toBeNull();
  expect(memory.listExtensions).toHaveBeenCalledOnce();
  expect(memory.browseLibrary).not.toHaveBeenCalled();
});

test('retires an open library after disable even when re-enabled in the same update', async () => {
  const memory = mount();
  memory.browseLibrary.mockResolvedValue(list([decision], 'vault-1'));
  let finish!: (detail: MemoryLibraryResult<MemoryLibraryDetail>) => void;
  memory.readLibraryEntry
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(record(decision, 'Fresh record body'));
  await openLibrary('memoryKnowledgeTab');
  await selectEntry(decision);

  act(() => {
    memory.changeExtension('knowledge', false);
    memory.changeExtension('knowledge', true);
  });
  expect(screen.getByRole('button', { name: 'memoryOverviewTab' }).getAttribute('aria-current')).toBe(
    'page',
  );
  expect(screen.getByRole('button', { name: 'memoryKnowledgeTab' })).toBeTruthy();
  await act(async () => finish(record(decision, 'Content from the retired view')));
  expect(screen.queryByText('Content from the retired view')).toBeNull();
  expect(memory.browseLibrary).toHaveBeenCalledOnce();

  await openLibrary('memoryKnowledgeTab');
  await selectEntry(decision);
  await screen.findByText('Fresh record body');
  act(() => memory.changeExtension('knowledge', false));
  expect(screen.queryByRole('button', { name: 'memoryKnowledgeTab' })).toBeNull();
  expect(screen.getByRole('button', { name: 'memoryWikiTab' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'memoryOverviewTab' }).getAttribute('aria-current')).toBe(
    'page',
  );
  expect(screen.queryByText('Fresh record body')).toBeNull();
});

test('refreshes Files without waiting for or requesting hidden index status', async () => {
  const memory = mount();
  let finish!: (result: { success: boolean; index: MemoryIndexStatus }) => void;
  memory.getIndexStatus.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await waitFor(() => expect(memory.getIndexStatus).toHaveBeenCalledTimes(1));

  await openLibrary('memoryFilesTab');
  const refresh = screen.getByRole('button', { name: 'memoryRefresh' });
  expect(refresh.hasAttribute('disabled')).toBe(false);
  const initialOverview = await memory.getOverview.mock.results[0].value;
  memory.getOverview.mockResolvedValueOnce({
    ...initialOverview,
    overview: { ...initialOverview.overview, documents: [] },
  });
  fireEvent.click(refresh);
  await waitFor(() => expect(memory.getOverview).toHaveBeenCalledTimes(2));
  expect(memory.getIndexStatus).toHaveBeenCalledTimes(1);

  await openLibrary('memoryOverviewTab');
  await screen.findByText('memoryIndexKeywordOnly');
  await act(async () =>
    finish({
      success: true,
      index: { available: true, dirty: false, health: MemoryIndexHealth.ProviderReady },
    }),
  );
  expect(screen.queryByText('memoryProviderReady')).toBeNull();
  expect(memory.getIndexStatus).toHaveBeenCalledTimes(2);
});

test('groups a memory filename with an invalid date by its modification date', async () => {
  const memory = mount();
  await screen.findByText('memoryIndexKeywordOnly');
  memory.getOverview.mockResolvedValueOnce({
    success: true,
    overview: {
      documents: [{
        id: 'memory/2026-13-01-plan.md',
        relativePath: 'memory/2026-13-01-plan.md',
        fileName: '2026-13-01-plan.md',
        title: 'Planning notes',
        kind: 'daily',
        date: '2026-13-01',
        modifiedAt: Date.UTC(2026, 10, 16),
        size: 100,
        preview: '',
      }],
      counts: { total: 1, longTerm: 0, daily: 1 },
      index: { available: false, dirty: false, loading: true },
    },
  });
  await openLibrary('memoryTimelineTab');
  fireEvent.click(screen.getByRole('button', { name: 'memoryRefresh' }));
  expect(await screen.findByText('November 2026')).toBeTruthy();
  expect(screen.getByText('Planning notes')).toBeTruthy();
});

test('loads Knowledge on demand, pins native details and clears prior evidence on a new query', async () => {
  const memory = mount();
  memory.browseLibrary
    .mockResolvedValueOnce(list([decision], 'vault-1'))
    .mockResolvedValueOnce({ status: 'changed' })
    .mockResolvedValueOnce(list([], 'vault-2'));
  memory.readLibraryEntry.mockResolvedValue({
    status: 'ready',
    data: {
      entry: decision,
      body: 'Keep PostgreSQL in production.',
      sources: [
        {
          label: 'Architecture review notes',
          excerpt: 'Parallel writes were required.',
          verified: true,
        },
      ],
      history: [{ revision: 2, action: 'Decision confirmed' }],
    },
  });
  await screen.findByText('memoryIndexKeywordOnly');
  expect(memory.browseLibrary).not.toHaveBeenCalled();

  await openLibrary('memoryKnowledgeTab');
  await screen.findByText('memoryLibraryChooseEntry');
  expect(memory.readLibraryEntry).not.toHaveBeenCalled();
  await selectEntry(decision);
  expect(await screen.findByRole('heading', { name: decision.title })).toBeTruthy();
  expect(screen.getByText('Parallel writes were required.')).toBeTruthy();
  expect(screen.getByText('Decision confirmed')).toBeTruthy();
  expect(screen.queryByPlaceholderText('memorySearchPlaceholder')).toBeNull();
  expect(memory.readLibraryEntry).toHaveBeenCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'main',
    id: decision.id,
    scope: 'vault-1',
  });

  fireEvent.change(screen.getByRole('searchbox', { name: 'memoryKnowledgeSearch' }), {
    target: { value: 'postgres' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibrarySearchAction' }));
  await screen.findByText('memoryLibraryChanged');
  expect(screen.queryByText('Parallel writes were required.')).toBeNull();
  expect(memory.browseLibrary).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'main',
    query: 'postgres',
  });
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibraryRetry' }));
  await screen.findByText('memoryLibraryNoMatches');
  expect(memory.browseLibrary).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'main',
    query: 'postgres',
  });
});

test('reads native Wiki results and navigates to a scoped related page without loading embedded images', async () => {
  const memory = mount();
  const project: MemoryLibraryEntry = {
    id: 'syntheses/project.md',
    title: 'Migration overview',
    kind: 'synthesis',
  };
  const source: MemoryLibraryEntry = {
    id: 'sources/review.md',
    title: 'Design review',
    kind: 'source',
  };
  memory.browseLibrary
    .mockResolvedValueOnce({ status: 'ready', data: { entries: [], overviewHasPages: true } })
    .mockResolvedValueOnce(list([project]));
  const embedded = [
    '## Database migration',
    '',
    '[External reference](https://example.invalid/reference)',
    '',
    '![External image](https://example.invalid/preview.png)',
    '',
    '<div><p>Authored HTML paragraph.</p><img src="https://example.invalid/raw.png" alt="Raw image"></div>',
    '',
    '<!-- openclaw:human:start -->',
  ].join('\n');
  memory.readLibraryEntry
    .mockResolvedValueOnce({
      status: 'ready',
      data: { entry: project, body: embedded, related: [source] },
    })
    .mockResolvedValueOnce(record(source, 'Reference material'));

  await openLibrary('memoryWikiTab');
  await screen.findByText('memoryWikiOverviewEmpty');
  fireEvent.change(screen.getByRole('searchbox', { name: 'memoryWikiSearch' }), {
    target: { value: 'migration' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibrarySearchAction' }));
  await selectEntry(project);
  expect(await screen.findByRole('heading', { name: 'Database migration' })).toBeTruthy();
  expect(screen.getByText('External reference')).toBeTruthy();
  expect(screen.getByText('Authored HTML paragraph.')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'External reference' })).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByText(/openclaw:human:start/)).toBeNull();
  expect(memory.browseLibrary).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Wiki,
    agentId: 'main',
    query: 'migration',
  });
  fireEvent.click(screen.getByRole('button', { name: source.title }));
  await screen.findByText('Reference material');
  expect(memory.readLibraryEntry).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Wiki,
    agentId: 'main',
    id: source.id,
  });
});

test('distinguishes disconnected and unavailable libraries from empty results and keeps Files reachable', async () => {
  const memory = mount();
  memory.browseLibrary
    .mockResolvedValueOnce({ status: 'offline' })
    .mockResolvedValueOnce({ status: 'unavailable' });
  await openLibrary('memoryWikiTab');
  await screen.findByText('memoryLibraryOffline');
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibraryRetry' }));
  await screen.findByText('memoryWikiUnavailable');
  expect(screen.queryByText('memoryWikiEmpty')).toBeNull();
  await openLibrary('memoryFilesTab');
  await screen.findByText('memoryFilesEmpty');
});

test('never replaces a newer Knowledge selection with a late response', async () => {
  const memory = mount();
  memory.browseLibrary.mockResolvedValue(list([decision, review], 'vault-1'));
  let finish!: (result: MemoryLibraryResult<MemoryLibraryDetail>) => void;
  memory.readLibraryEntry
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(record(review, 'Current selection'));
  await openLibrary('memoryKnowledgeTab');
  await selectEntry(decision);
  await selectEntry(review);
  await screen.findByText('Current selection');
  await act(async () => finish(record(decision, 'Stale record body')));
  expect(screen.queryByText('Stale record body')).toBeNull();
  expect(screen.getByText('Current selection')).toBeTruthy();
});

test('discards old library content and its scope on assistant changes', async () => {
  const memory = mount();
  memory.browseLibrary
    .mockResolvedValueOnce(list([decision], 'main-vault'))
    .mockResolvedValueOnce(list([review], 'research-vault'));
  let finish!: (result: MemoryLibraryResult<MemoryLibraryDetail>) => void;
  memory.readLibraryEntry
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(record(review, 'Research record body'));
  await openLibrary('memoryKnowledgeTab');
  await selectEntry(decision);
  await screen.findByRole('option', { name: 'Research' });
  fireEvent.change(screen.getByRole('combobox', { name: 'memoryAssistant' }), {
    target: { value: 'research' },
  });
  await openLibrary('memoryKnowledgeTab');
  await selectEntry(review);
  await screen.findByText('Research record body');
  await act(async () => finish(record(decision, 'Old assistant library body')));
  expect(screen.queryByText('Old assistant library body')).toBeNull();
  expect(memory.browseLibrary).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'research',
  });
  expect(memory.readLibraryEntry).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'research',
    id: review.id,
    scope: 'research-vault',
  });
});

test('passes the native body offset and replaces the prior page on continuation', async () => {
  const memory = mount();
  const recordHash = 'a'.repeat(64);
  memory.browseLibrary.mockResolvedValue(list([decision], 'vault-1'));
  memory.readLibraryEntry
    .mockResolvedValueOnce({
      status: 'ready',
      data: {
        entry: decision,
        body: 'First page',
        partial: true,
        nextOffset: 248,
        recordHash,
        sources: [{ label: 'Citation' }],
        history: [{ revision: 1, action: 'Original revision' }],
      },
    })
    .mockResolvedValueOnce({
      status: 'ready',
      data: { entry: decision, body: 'Next page', recordHash },
    })
    .mockResolvedValueOnce(record(decision, 'First page'));
  await openLibrary('memoryKnowledgeTab');
  await selectEntry(decision);
  await screen.findByText('First page');
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibraryNextPage' }));
  await screen.findByText('Next page');
  expect(screen.queryByText('First page')).toBeNull();
  expect(screen.getByText('Citation')).toBeTruthy();
  expect(screen.getByText('Original revision')).toBeTruthy();
  expect(memory.readLibraryEntry).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'main',
    id: decision.id,
    scope: 'vault-1',
    offset: 248,
    recordHash,
  });
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibraryFirstPage' }));
  await screen.findByText('First page');
  expect(memory.readLibraryEntry).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'main',
    id: decision.id,
    scope: 'vault-1',
  });
});

test('retains only the selected result page and uses the native snapshot to navigate both ways', async () => {
  const memory = mount();
  const scope = 'vault-1';
  const snapshot = 'fts-1';
  memory.browseLibrary
    .mockResolvedValueOnce(list([], scope))
    .mockResolvedValueOnce({
      status: 'ready',
      data: { entries: [decision], scope, snapshot, nextOffset: 1 },
    })
    .mockResolvedValueOnce({ status: 'ready', data: { entries: [review], scope, snapshot } })
    .mockResolvedValueOnce({
      status: 'ready',
      data: { entries: [decision], scope, snapshot, nextOffset: 1 },
    });
  await openLibrary('memoryKnowledgeTab');
  await screen.findByText('memoryKnowledgeEmpty');
  fireEvent.change(screen.getByRole('searchbox', { name: 'memoryKnowledgeSearch' }), {
    target: { value: ' database ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibrarySearchAction' }));
  fireEvent.click(await screen.findByRole('button', { name: 'memoryLibraryNextResults' }));
  await screen.findByRole('button', { name: new RegExp(review.title) });
  expect(screen.queryByRole('button', { name: new RegExp(decision.title) })).toBeNull();
  expect(memory.browseLibrary).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'main',
    query: 'database',
    scope,
    snapshot,
    offset: 1,
  });
  fireEvent.click(screen.getByRole('button', { name: 'memoryLibraryPreviousResults' }));
  await screen.findByRole('button', { name: new RegExp(decision.title) });
  expect(screen.queryByRole('button', { name: new RegExp(review.title) })).toBeNull();
  expect(memory.browseLibrary).toHaveBeenLastCalledWith({
    library: MemoryLibrary.Knowledge,
    agentId: 'main',
    query: 'database',
    scope,
    snapshot,
    offset: 0,
  });
  expect(memory.readLibraryEntry).not.toHaveBeenCalled();
});
