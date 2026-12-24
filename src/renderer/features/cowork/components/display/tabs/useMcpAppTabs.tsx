import { MCP_APP_FILE_TOO_LARGE, mcpAppRecord } from '@shared/plugins/mcpApps';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { McpAppView, type McpAppViewContext } from '@/libs/openclaw-chat/components/mcp-app/view';
import { isNativeMcpAppPreview } from '@/libs/openclaw-chat/pipeline/native-mcp-app';
import { i18nService } from '@/services/i18n';

import { McpAppLoadingStatus } from '../../mcpApps/McpAppLoadingStatus';
import { APP_BUTTON } from '../../mcpApps/mcpAppStyles';
import {
  isWorkspaceAppEntry,
  MCP_APP_WORKSPACE_CONTROLS_CLOSE_EVENT,
  MCP_APP_WORKSPACE_EVENT,
  type McpAppWorkspaceControlsEntry,
  type McpAppWorkspaceEntry,
  type McpAppWorkspaceLoadEntry,
} from '../../mcpApps/workspaceApps';
import type { CoworkDisplayTab } from '../CoworkDisplayPanel';
import { McpAppTabIcon } from './McpAppTabIcon';

type FileLoadFailure = 'unknown' | { maxBytes: number };
type FileTab = McpAppWorkspaceLoadEntry & { failure?: FileLoadFailure };
type AppTab = McpAppWorkspaceEntry | FileTab | McpAppWorkspaceControlsEntry;

function formatFileLimit(bytes: number) {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`;
  if (bytes % 1024 === 0) return `${bytes / 1024} KiB`;
  return `${bytes} B`;
}

function fileLoadFailure(error: unknown): FileLoadFailure {
  const failure = mcpAppRecord(error);
  const details = mcpAppRecord(failure?.details);
  const maxBytes = details?.maxBytes;
  if (
    failure?.gatewayCode === 'INVALID_REQUEST' && details?.type === MCP_APP_FILE_TOO_LARGE &&
    typeof maxBytes === 'number' && Number.isSafeInteger(maxBytes) && maxBytes > 0
  ) return { maxBytes };
  return 'unknown';
}

function fileLoadMessage(failure: FileLoadFailure, retryable?: boolean) {
  if (typeof failure === 'object')
    return i18nService.t('mcpAppsFileTooLarge').replace('{size}', formatFileLimit(failure.maxBytes));
  return i18nService.t(retryable === false ? 'mcpAppsOperationUnknown' : 'mcpAppsUnavailable');
}

function ControlsPanel({
  entry,
  active,
}: {
  entry: McpAppWorkspaceControlsEntry;
  active: boolean;
}) {
  const mount = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    entry.attach(mount.current);
    return () => entry.attach(null);
  }, [entry]);
  useLayoutEffect(() => {
    if (!active) entry.onDeactivate?.();
  }, [entry, active]);
  return (
    <div
      ref={mount}
      hidden={!active}
      className="absolute inset-0 z-20 overflow-y-auto bg-background"
    />
  );
}

function AppPanel({
  entry,
  active,
  register,
  reveal,
}: {
  entry: McpAppWorkspaceEntry;
  active: boolean;
  register: (view: McpAppView | null) => void;
  reveal: () => void;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const currentView = useRef<McpAppView>();
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  useLayoutEffect(() => {
    const host = mount.current;
    if (!host) return;
    // Adopt the empty custom element before creating any iframe. It keeps this
    // document for its entire lifetime, including workspace detachment.
    const view = new McpAppView();
    view.preview = entry.preview;
    view.context = entry.context;
    view.fillContainer = true;
    view.revealCanvas = () => revealRef.current();
    host.append(view);
    currentView.current = view;
    register(view);
    return () => {
      currentView.current = undefined;
      register(null);
      view.remove();
    };
  }, [entry.preview, entry.context, register]);
  useLayoutEffect(() => {
    currentView.current?.refreshPresentation();
    if (!active) return;
    let listening = true;
    const resume = () =>
      queueMicrotask(() => {
        if (listening) currentView.current?.resume();
      });
    resume();
    const stop = entry.context.apps.subscribe(resume);
    const view = currentView.current;
    return () => {
      listening = false;
      stop();
      view?.cancelReopen();
    };
  }, [active, entry]);
  return <div ref={mount} hidden={!active} className="absolute inset-0 z-20 bg-background" />;
}

export function useMcpAppTabs(sessionId: string, select: (id: string) => void, open: () => void) {
  const [entries, setEntries] = useState<AppTab[]>([]);
  const entriesRef = useRef(entries);
  const update = useCallback((change: (current: AppTab[]) => AppTab[]) => {
    entriesRef.current = change(entriesRef.current);
    setEntries(entriesRef.current);
  }, []);
  const latest = useRef({ sessionId, select, open });
  latest.current = { sessionId, select, open };
  const views = useRef(new Map<string, McpAppView>());
  const registrations = useRef(new Map<string, (view: McpAppView | null) => void>());
  const operations = useRef(new Map<string, AbortController>());
  const focusLocalExport = useCallback((filePath: string, handlerId?: string) => {
    const { sessionId, select, open } = latest.current;
    const matches = entriesRef.current.filter(item =>
      'preview' in item && item.sessionId === sessionId && item.filePath === filePath &&
      (handlerId === undefined || item.fileHandlerId === handlerId) && views.current.get(item.id)?.hasLocalExport,
    );
    if (matches.length !== 1) return false;
    select(matches[0].id);
    open();
    return true;
  }, []);
  const loadFile = useCallback(
    (entry: McpAppWorkspaceLoadEntry) => {
      if (entry.sessionId !== latest.current.sessionId) return;
      const previous = entriesRef.current.find(item => item.id === entry.id);
      if (previous && 'preview' in previous) previous.dispose?.();
      operations.current.get(entry.id)?.abort();
      const abort = new AbortController();
      operations.current.set(entry.id, abort);
      const pending: FileTab = { ...entry, failure: undefined };
      update(current =>
        current.some(item => item.id === entry.id)
          ? current.map(item => (item.id === entry.id ? pending : item))
          : [...current, pending],
      );
      const current = () =>
        !abort.signal.aborted &&
        latest.current.sessionId === pending.sessionId &&
        entriesRef.current.includes(pending);
      void (async () => {
        try {
          if (!current()) return;
          const result = await pending.load(abort.signal);
          if (!current()) return;
          if (!isNativeMcpAppPreview(result.preview) || !result.context.isCurrent())
            throw new Error('File App view is no longer current');
          const ready: McpAppWorkspaceEntry = {
            id: pending.id,
            sessionId: pending.sessionId,
            filePath: pending.filePath,
            fileHandlerId: pending.fileHandlerId,
            label: pending.label,
            ...result,
          };
          // Fill the reserved tab without selecting it again after navigation.
          update(items => items.map(item => (item === pending ? ready : item)));
        } catch (error) {
          if (current()) {
            const failure = fileLoadFailure(error);
            update(items =>
              items.map(item => (item === pending ? { ...pending, failure } : item)),
            );
          }
        } finally {
          if (operations.current.get(entry.id) === abort) operations.current.delete(entry.id);
        }
      })();
    },
    [update],
  );
  useLayoutEffect(() => {
    const listener = (event: Event) => {
      const entry: unknown = (event as CustomEvent).detail;
      if (!isWorkspaceAppEntry(entry) || entry.sessionId !== latest.current.sessionId) return;
      if ('attach' in entry) {
        if (event.type === MCP_APP_WORKSPACE_CONTROLS_CLOSE_EVENT) {
          if (!entriesRef.current.includes(entry)) return;
          entry.onClose();
          update(current => current.filter(item => item !== entry));
          return;
        }
        if (!entry.isCurrent()) return;
        const previous = entriesRef.current.find(item => item.id === entry.id);
        if (previous && previous !== entry && 'attach' in previous) previous.onClose();
        update(current => [...current.filter(item => item.id !== entry.id), entry]);
      } else if ('load' in entry) {
        const existing = entriesRef.current.find(item => item.id === entry.id);
        const view = views.current.get(entry.id);
        if (
          !existing ||
          'attach' in existing ||
          ('load' in existing
            ? existing.failure && existing.retryable !== false
            : entry.retryable !== false && !view?.hasLocalExport &&
              (!(view?.context ?? existing.context).isCurrent() || view?.error || view?.closed))
        )
          loadFile(entry);
      } else {
        if (!entry.context.isCurrent()) return;
        const previous = entriesRef.current.find(item => item.id === entry.id);
        if (previous && 'preview' in previous && previous.filePath &&
          previous.filePath === entry.filePath && views.current.get(previous.id)?.hasLocalExport) {
          // Consume this open without replacing the only copy of the user's edits.
          if (entry.dispose !== previous.dispose) entry.dispose?.();
          event.preventDefault();
        } else if (!(previous && 'preview' in previous && previous.context.isCurrent() &&
          previous.preview.viewId === entry.preview.viewId)) {
          if (previous && 'preview' in previous) previous.dispose?.();
          operations.current.get(entry.id)?.abort();
          update(current => [...current.filter(item => item.id !== entry.id), entry]);
          event.preventDefault();
        }
      }
      latest.current.select(entry.id);
      latest.current.open();
    };
    window.addEventListener(MCP_APP_WORKSPACE_EVENT, listener);
    window.addEventListener(MCP_APP_WORKSPACE_CONTROLS_CLOSE_EVENT, listener);
    const pending = operations.current;
    return () => {
      window.removeEventListener(MCP_APP_WORKSPACE_EVENT, listener);
      window.removeEventListener(MCP_APP_WORKSPACE_CONTROLS_CLOSE_EVENT, listener);
      for (const abort of pending.values()) abort.abort();
      pending.clear();
      for (const entry of entriesRef.current) {
        if ('attach' in entry) entry.onClose();
        if ('preview' in entry) entry.dispose?.();
      }
    };
  }, [loadFile, update]);
  useLayoutEffect(() => {
    update(current =>
      current.filter(entry => {
        if ('preview' in entry || entry.sessionId === sessionId) return true;
        if ('attach' in entry) entry.onClose();
        operations.current.get(entry.id)?.abort();
        operations.current.delete(entry.id);
        registrations.current.delete(entry.id);
        return false;
      }),
    );
  }, [sessionId, update]);
  const closeTab = async (id: string) => {
    const closingEntry = entriesRef.current.find(item => item.id === id);
    if (!closingEntry) return;
    if ('attach' in closingEntry) {
      closingEntry.onClose();
      update(current => current.filter(item => item !== closingEntry));
      return;
    }
    operations.current.get(id)?.abort();
    operations.current.delete(id);
    if ('load' in closingEntry) {
      update(current => current.filter(item => item !== closingEntry));
      registrations.current.delete(id);
      return;
    }
    const view = views.current.get(id);
    await view?.closeApp();
    closingEntry.dispose?.();
    if (view?.contextCleanupUnconfirmed)
      window.dispatchEvent(
        new CustomEvent('app:showToast', { detail: i18nService.t('mcpAppsCloseUnknown') }),
      );
    update(current => current.filter(item => item !== closingEntry));
    if (!entriesRef.current.some(item => item.id === id))
      registrations.current.delete(id);
  };
  const tabs: CoworkDisplayTab[] = entries
    .filter(entry => entry.sessionId === sessionId)
    .map(entry => ({
      id: entry.id,
      label: entry.label ?? ('preview' in entry ? entry.preview.title : ''),
      icon: (
        <McpAppTabIcon
          preview={'preview' in entry ? entry.preview : undefined}
          context={'context' in entry ? entry.context : undefined}
          icons={'icons' in entry ? entry.icons : undefined}
          label={entry.label ?? ('preview' in entry ? entry.preview.title : '')}
        />
      ),
      onSelect: () => select(entry.id),
      onClose: () => closeTab(entry.id),
      onWorkspaceCleanup: () => {
        if (views.current.get(entry.id)?.retainOnWorkspaceCleanup) return false;
        return closeTab(entry.id);
      },
    }));
  return {
    readWorkspaceContext(): McpAppViewContext | undefined {
      for (const entry of entriesRef.current) {
        if (entry.sessionId !== latest.current.sessionId || !('preview' in entry)) continue;
        const context = views.current.get(entry.id)?.workspaceContext;
        if (context) return context;
      }
    },
    async prepareContext(sessionId: string, signal: AbortSignal): Promise<void> {
      const entries = entriesRef.current.filter(
        entry => entry.sessionId === sessionId && 'preview' in entry,
      );
      for (const entry of entries) {
        if (latest.current.sessionId !== sessionId || signal.aborted) return;
        if (!entriesRef.current.includes(entry)) continue;
        const view = views.current.get(entry.id);
        await view?.prepareContext(signal).catch(() => undefined);
      }
    },
    promote: (from: string, to: string, workspace?: McpAppViewContext) => {
      update(current =>
        current.map(entry =>
          entry.sessionId === from && 'preview' in entry &&
          (!workspace || (entry.context.apps === workspace.apps &&
            entry.context.sessionKey === workspace.sessionKey))
            ? { ...entry, sessionId: to }
            : entry,
        ),
      );
    },
    tabs,
    hasRetainedPanels: entries.some(entry => 'preview' in entry),
    focusLocalExport,
    focusFile: (filePath: string, handlerId?: string) => {
      const entry = entriesRef.current.find(
        item =>
          item.sessionId === sessionId &&
          'filePath' in item &&
          item.filePath === filePath &&
          (handlerId === undefined || item.fileHandlerId === handlerId) &&
          ('load' in item ||
            views.current.get(item.id)?.hasLocalExport ||
            ((views.current.get(item.id)?.context ?? item.context).isCurrent() &&
              !views.current.get(item.id)?.error &&
              !views.current.get(item.id)?.closed)),
      );
      if (!entry) return false;
      if ('load' in entry && entry.failure) loadFile(entry);
      select(entry.id);
      open();
      return true;
    },
    panels: (activeId: string | null) =>
      entries.map(entry => {
        if ('attach' in entry)
          return (
            <ControlsPanel
              key={entry.id}
              entry={entry}
              active={entry.sessionId === sessionId && entry.id === activeId}
            />
          );
        if ('load' in entry)
          return (
            <div
              key={entry.id}
              hidden={entry.sessionId !== sessionId || entry.id !== activeId}
              className="absolute inset-0 z-20 bg-background"
            >
              <div className="flex h-full items-center justify-center gap-3 p-4 text-xs text-secondary">
                {entry.failure ? (
                  <>
                    <span role="alert">
                      {fileLoadMessage(entry.failure, entry.retryable)}
                    </span>
                    {entry.retryable !== false && (
                      <button type="button" className={APP_BUTTON} onClick={() => loadFile(entry)}>
                        {i18nService.t('mcpAppsRetry')}
                      </button>
                    )}
                  </>
                ) : (
                  <McpAppLoadingStatus />
                )}
              </div>
            </div>
          );
        let register = registrations.current.get(entry.id);
        if (!register) {
          register = view => {
            if (view) views.current.set(entry.id, view);
            else views.current.delete(entry.id);
          };
          registrations.current.set(entry.id, register);
        }
        return (
          <AppPanel
            key={entry.id}
            entry={entry}
            active={entry.sessionId === sessionId && entry.id === activeId}
            register={register}
            reveal={() => {
              select(entry.id);
              open();
            }}
          />
        );
      }),
  };
}
