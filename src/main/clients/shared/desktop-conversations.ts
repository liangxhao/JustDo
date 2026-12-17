import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { externalViewerKey, type ExternalViewerCatalog, type ExternalViewerRef, type ExternalViewerThread,
  type ExternalViewerUpdate } from '../../../shared/app/external-access.js';
import type { NativeSessionCursor } from '../../../shared/native-session-reader.js';
import type {
  ExternalConversationAction, ExternalConversationEvent, ExternalConversationReply, ExternalConversationSource,
} from '../../../shared/external-conversations.js';
import { Status, type SessionView } from '../../../shared/protocol.js';
import { writeDocument } from '../../storage/replace-file.js';
import { NativeSessionReader } from './native-session-reader.js';
import { productScopePattern, productSessionId, type ProductSessionCatalog } from './product-session-catalog.js';

function viewerRef(value: unknown): ExternalViewerRef | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, scope, source } = value as Record<string, unknown>;
  if (typeof scope !== 'string' || !productScopePattern.test(scope) || typeof id !== 'string' ||
      !id || id.length > 256 || (source !== 'official' && source !== 'external' && source !== 'chrome') ||
      (source !== 'official' && !productSessionId.test(id)) || id.includes('\\') || id.includes('/') ||
      id.includes(':') || id.includes('\0')) return;
  return { id, scope, source };
}

export function desktopConversations(options: {
  catalog: ProductSessionCatalog;
  profileSetting: string;
  defaultOfficialHome: string;
  node(): string | undefined;
  activeScope(): string | undefined;
  request(scope: string, source: ExternalConversationSource, action: ExternalConversationAction): Promise<ExternalConversationReply>;
  chooseProfile(path: string): Promise<string | undefined>;
  update(value: ExternalViewerUpdate): void;
}) {
  let reader: NativeSessionReader | undefined;
  let preference: Promise<string> | undefined;
  let watcher: FSWatcher | undefined;
  let watchingPath: string | undefined;
  let changed: ReturnType<typeof setTimeout> | undefined;
  let active: ExternalViewerRef | undefined;
  let pendingList: Promise<ExternalViewerCatalog> | undefined;
  let official: { scope: string; next?: NativeSessionCursor; rows: Map<string, ExternalViewerThread> } | undefined;
  let officialQueue = Promise.resolve();
  let officialDirty = true;
  let officialGeneration = 0;
  let closed = false;
  const activity = new Map<string, { scope: string; runId: string; status: SessionView['status'] }>();

  function native() {
    const executable = options.node();
    if (!executable) throw new Error('Native session reader is unavailable');
    return reader ??= new NativeSessionReader(executable);
  }

  function officialProfile(): Promise<string> {
    return preference ??= readFile(options.profileSetting, 'utf8').then(text => {
      const { home } = JSON.parse(text) as { home?: unknown };
      return typeof home === 'string' && isAbsolute(home) ? home : options.defaultOfficialHome;
    }).catch(() => options.defaultOfficialHome);
  }

  async function officialHome(path?: string) {
    try {
      const home = await realpath(path ?? await officialProfile());
      if (!(await lstat(home)).isDirectory()) return;
      return { home, scope: createHash('sha256').update(home).digest('hex') };
    } catch { return; }
  }

  async function officialStore(home: string) {
    const store = join(home, 'sessions');
    return await lstat(store).then(entry => entry.isDirectory(), () => false);
  }

  function watchOfficial(directory: string, match: string | undefined, generation: number) {
    if (generation !== officialGeneration || closed) return;
    if (watchingPath === directory) return;
    watcher?.close();
    watchingPath = undefined;
    try {
      const observe = watch(directory, { recursive: match === undefined, persistent: false }, (_event, filename) => {
        if (watcher !== observe || generation !== officialGeneration || (match !== undefined && filename !== match)) return;
        clearTimeout(changed);
        changed = setTimeout(() => {
          if (watcher !== observe || generation !== officialGeneration) return;
          officialDirty = true;
          invalidate();
          if (active?.source === 'official') options.update({ type: 'refresh', ref: active });
        }, 500);
      });
      observe.on('error', () => {
        observe.close();
        if (watcher === observe) {
          watcher = undefined;
          watchingPath = undefined;
          officialDirty = true;
          invalidate();
        }
      });
      watcher = observe;
      watchingPath = directory;
    } catch { watcher = undefined; }
  }

  function invalidate() {
    pendingList = undefined;
    options.update({ type: 'catalog' });
  }

  async function selectOfficialProfile(reset: unknown) {
    if (reset !== undefined && reset !== true) throw new Error('Invalid profile selection');
    const home = reset === true ? options.defaultOfficialHome : await options.chooseProfile(await officialProfile());
    if (!home) return;
    const canonicalHome = reset === true ? home : (await officialHome(home))?.home;
    if (!canonicalHome) throw new Error('The selected DSH directory is unavailable');
    await writeDocument(options.profileSetting, JSON.stringify(reset === true ? {} : { home: canonicalHome }));
    officialGeneration++;
    preference = Promise.resolve(canonicalHome);
    watcher?.close();
    watcher = undefined;
    watchingPath = undefined;
    official = undefined;
    officialDirty = true;
    clearTimeout(changed);
    if (active?.source === 'official') {
      options.update({ type: 'refresh', ref: active });
      active = undefined;
    }
    invalidate();
    return canonicalHome;
  }

  async function productThreads(): Promise<ExternalViewerThread[]> {
    const rows = await options.catalog.list();
    const current = options.activeScope();
    return rows.filter(row => row.hasMessages).map(row => {
      const { source, scope, id } = row;
      const ref = { source, scope, id };
      const status = activity.get(externalViewerKey(ref))?.status;
      return { ...ref, title: row.title, updatedAt: row.updatedAt, archived: row.archived, model: row.externalModel,
        cwd: row.externalWorkspace, inCurrentScope: scope === current,
        status: status ?? (row.pending ? Status.Unknown : Status.Ready),
        canContinue: source === 'chrome' && scope === current && !row.archived };
    });
  }

  function officialThreads(more: boolean) {
    const generation = officialGeneration;
    const task = officialQueue.then(async () => {
      if (generation !== officialGeneration || closed) return;
      const configuredHome = await officialProfile();
      const profile = await officialHome(configuredHome);
      const exists = profile !== undefined && await officialStore(profile.home);
      if (generation !== officialGeneration || closed) return;
      if (!profile) {
        official = undefined;
        watchOfficial(dirname(configuredHome), basename(configuredHome), generation);
        return;
      }
      if (!exists) {
        official = undefined;
        watchOfficial(profile.home, 'sessions', generation);
        return;
      }
      watchOfficial(join(profile.home, 'sessions'), undefined, generation);
      if (official?.scope !== profile.scope) {
        official = { scope: profile.scope, rows: new Map() };
        officialDirty = true;
      }
      const page = official;
      const append = more && !officialDirty;
      if (append ? !page.next : !officialDirty) return;
      if (!append) officialDirty = false;
      const result = await native().listPage(profile.home, append ? page.next : undefined);
      if (generation !== officialGeneration || official !== page) return;
      if (!append) page.rows.clear();
      for (const row of result.threads) {
        if (row.hasMessages) page.rows.set(row.id, { ...row, source: 'official', scope: profile.scope, status: Status.Ready });
      }
      page.next = result.next;
    });
    officialQueue = task.catch(() => { if (generation === officialGeneration) officialDirty = true; });
    return officialQueue;
  }

  function list(more = false) {
    if (more) pendingList = undefined;
    if (!pendingList) {
      const result = Promise.all([productThreads(), officialThreads(more)])
        .then(([product]) => ({
          threads: [...product, ...official?.rows.values() ?? []].sort((a, b) => b.updatedAt - a.updatedAt),
          officialMore: !!official?.next,
        }));
      pendingList = result;
      void result.finally(() => { if (pendingList === result) pendingList = undefined; }).catch(() => {});
    }
    return pendingList;
  }

  async function store(ref: ExternalViewerRef) {
    if (ref.source === 'official') {
      const generation = officialGeneration;
      const profile = await officialHome();
      if (profile?.scope === ref.scope && await officialStore(profile.home) && generation === officialGeneration && !closed)
        return { home: profile.home, encoding: 'auto' as const, generation };
      return;
    }
    const entry = await options.catalog.get({ scope: ref.scope, source: ref.source, id: ref.id });
    if (entry?.hasMessages) return { home: entry.home, encoding: 'none' as const, entry };
  }

  function readOnly(view: SessionView): SessionView {
    return { sessionId: view.sessionId, status: view.status, messages: view.messages,
      runId: view.runId, outcome: view.outcome, failure: view.failure };
  }

  async function read(value: unknown) {
    const ref = viewerRef(value);
    if (!ref) return;
    active = ref;
    if (ref.source !== 'official') {
      const result = await options.request(ref.scope, ref.source, { kind: 'read', sessionId: ref.id });
      if (result.ok && result.view) return readOnly(result.view);
    }
    const location = await store(ref);
    if (!location) return;
    const result = await native().read(location.home, ref.id, location.encoding);
    if (location.encoding === 'auto' && location.generation !== officialGeneration) return;
    if (!result?.thread.hasMessages) return;
    const view = readOnly(result.view);
    return location.entry?.pending ? { ...view, status: Status.Unknown } : view;
  }

  async function preview(value: unknown) {
    if (!value || typeof value !== 'object') throw new Error('Invalid external attachment');
    const { ref: input, messageId, index } = value as Record<string, unknown>;
    const ref = viewerRef(input);
    if (!ref || (typeof messageId !== 'string' && (typeof messageId !== 'number' || !Number.isSafeInteger(messageId))) ||
        typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0)
      throw new Error('Invalid external attachment');
    if (ref.source !== 'official') {
      const result = await options.request(ref.scope, ref.source, { kind: 'preview', sessionId: ref.id, messageId, index });
      if (result.ok && result.preview) return result.preview;
    }
    const location = await store(ref);
    const output = location && await native().preview(location.home, ref.id, messageId, index, location.encoding);
    if (!output || (location?.encoding === 'auto' && location.generation !== officialGeneration))
      throw new Error('External attachment unavailable');
    return output;
  }

  return {
    list: () => list(), moreOfficial: () => list(true), read, preview, officialProfile, selectOfficialProfile, invalidate,
    release(value: unknown) {
      const ref = viewerRef(value);
      if (active && ref && externalViewerKey(active) === externalViewerKey(ref)) active = undefined;
    },
    observe(scope: string, event: ExternalConversationEvent) {
      const ref = { source: event.source, id: event.sessionId, scope };
      const key = externalViewerKey(ref);
      const current = activity.get(key);
      if (current?.runId !== event.runId || current.status !== event.view.status) {
        if (event.view.status === Status.Running || event.view.status === Status.Stopping)
          activity.set(key, { scope, runId: event.runId, status: event.view.status });
        else activity.delete(key);
        invalidate();
      }
      if (active && externalViewerKey(active) === key) options.update({ type: 'view', ref, view: readOnly(event.view) });
    },
    hostChanged(scope?: string) {
      for (const [key, value] of activity) if (!scope || value.scope === scope) activity.delete(key);
      if (active && active.source !== 'official' && (!scope || active.scope === scope))
        options.update({ type: 'refresh', ref: active });
      invalidate();
    },
    close() {
      closed = true;
      officialGeneration++;
      clearTimeout(changed);
      watcher?.close();
      activity.clear();
      active = undefined;
    },
  };
}
