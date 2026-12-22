import {
  DndContext,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  ChatBubbleLeftRightIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderIcon,
  FolderOpenIcon,
} from '@heroicons/react/24/outline';
import { SESSION_HISTORY_GROUPING_PREFERENCE_KEY } from '@shared/app/rendererPreferences';
import {
  SESSION_LIST_PAGE_SIZE,
  type SessionDirectoryEntry,
} from '@shared/cowork/sessionDirectory';
import React, { useEffect, useId, useMemo, useState } from 'react';
import { useSyncExternalStore } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { useAutomaticErrorRetryIndicators } from '@/features/cowork/components/sessions/automaticErrorRetryIndicators';
import CoworkSessionItem from '@/features/cowork/components/sessions/CoworkSessionItem';
import CreateGroupModal from '@/features/cowork/components/sessions/CreateGroupModal';
import SessionGroupHeader from '@/features/cowork/components/sessions/SessionGroupHeader';
import SessionGroupPanel from '@/features/cowork/components/sessions/SessionGroupPanel';
import {
  selectExpandedGroupIds,
  selectGroups,
  selectUnreadSessionIds,
} from '@/features/cowork/coworkSelectors';
import { coworkService } from '@/features/cowork/coworkService';
import {
  deleteGroup as deleteGroupAction,
  reorderGroups,
  toggleGroupExpanded,
  updateGroup,
} from '@/features/cowork/coworkSlice';
import type {
  CoworkSessionSummary,
  CreateGroupInput,
  SessionGroup,
  UpdateGroupInput,
} from '@/features/cowork/coworkTypes';
import {
  DEFAULT_COLLAPSED_SESSION_DATE_GROUP_KEYS,
  getSessionDateGroupKey,
  getSessionWorkspaceKey,
  groupSessionsByDate,
  groupSessionsByWorkspace,
  partitionSidebarSessions,
  type SessionDateGroupKey,
  SessionHistoryGrouping,
  type SidebarSessionBuckets,
} from '@/features/cowork/sessionPresentation';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { i18nService } from '@/services/i18n';
import { rendererPreferences } from '@/services/rendererPreferences';
import type { RootState } from '@/store';

import SessionListPageFooter, { type SessionListPageFooterProps } from './SessionListPageFooter';
import { useWorkspaceSessionPages } from './useWorkspaceSessionPages';

type ListDirectoryEntry = SessionDirectoryEntry;
type SessionHistoryScope = keyof SidebarSessionBuckets;
type SourceHistoryScope = Exclude<SessionHistoryScope, 'regular'>;
const EMPTY_SESSION_GROUPS: SessionGroup[] = [];

const historyGroupKey = (scope: SessionHistoryScope, mode: SessionHistoryGrouping, key: string) =>
  `${scope}:${mode}:${key}`;

interface HistoryGroupPage {
  key: string;
  label: string;
  path?: string;
  showPath?: boolean;
  isWorkspace?: boolean;
  count: number;
  isCollapsed: boolean;
  sessions: CoworkSessionSummary[];
  footer: SessionListPageFooterProps;
  onToggle: () => void;
}

interface UngroupedDroppableZoneProps {
  unGroupedSessions: CoworkSessionSummary[];
  renderSession: (session: CoworkSessionSummary) => React.ReactNode;
  historyGroups: HistoryGroupPage[];
  pinnedGroup?: HistoryGroupPage;
  grouping?: SessionHistoryGrouping;
  onGroupingChange: (grouping: SessionHistoryGrouping) => void;
}

const dateGroupLabels: Record<SessionDateGroupKey, string> = {
  pinned: 'sessionGroupPinned',
  today: 'sessionGroupToday',
  yesterday: 'sessionGroupYesterday',
  previous7Days: 'sessionGroupPrevious7Days',
  previous30Days: 'sessionGroupPrevious30Days',
  earlier: 'sessionGroupEarlier',
};

function SessionHistoryGroup({ group, renderSession }: {
  group: HistoryGroupPage;
  renderSession: UngroupedDroppableZoneProps['renderSession'];
}) {
  return (
    <section className="mb-1 last:mb-0">
      <button
        type="button"
        onClick={group.onToggle}
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors hover:bg-surface-raised"
        aria-expanded={!group.isCollapsed}
        aria-label={`${group.showPath ? group.path : group.label} · ${group.count} · ${i18nService.t(
          group.isCollapsed ? 'expand' : 'collapse',
        )}`}
        title={group.path}
      >
        <ChevronRightIcon
          className={`h-3.5 w-3.5 shrink-0 text-secondary transition-transform ${
            group.isCollapsed ? '' : 'rotate-90'
          }`}
        />
        {group.isWorkspace && <FolderIcon className="h-3.5 w-3.5 shrink-0 text-primary" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold text-foreground/80">{group.label}</span>
          {group.showPath && <span className="block truncate text-[10px] text-secondary" dir="ltr">{group.path}</span>}
        </span>
        <span className="ml-auto min-w-5 px-1.5 py-0.5 text-center text-[10px] font-medium tabular-nums text-secondary">
          {group.count}
        </span>
      </button>
      {!group.isCollapsed && (
        <div className="space-y-0.5">
          {group.sessions.map(renderSession)}
          <SessionListPageFooter {...group.footer} />
        </div>
      )}
    </section>
  );
}

function SessionHistoryHeader({ grouping, onGroupingChange }: Pick<
  UngroupedDroppableZoneProps, 'grouping' | 'onGroupingChange'
>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 py-1">
      <span
        className="min-w-0 truncate text-xs font-medium text-secondary"
        title={i18nService.t('coworkHistory')}
      >
        {i18nService.t('coworkHistory')}
      </span>
      {grouping && (
        <SessionHistoryGroupingButtons
          grouping={grouping}
          onGroupingChange={onGroupingChange}
          label={i18nService.t('sessionHistoryGrouping')}
        />
      )}
    </div>
  );
}

function SessionHistoryGroupingButtons({ grouping, onGroupingChange, label }: {
  grouping: SessionHistoryGrouping;
  onGroupingChange: (grouping: SessionHistoryGrouping) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="ml-auto inline-flex shrink-0 items-center gap-0.5">
      {([
        [SessionHistoryGrouping.Time, 'sessionHistoryGroupByTime', ClockIcon],
        [SessionHistoryGrouping.Workspace, 'sessionHistoryGroupByWorkspace', FolderOpenIcon],
      ] as const).map(([mode, title, Icon]) => (
        <button
          key={mode}
          type="button"
          aria-pressed={grouping === mode}
          aria-label={i18nService.t(title)}
          title={i18nService.t(title)}
          onClick={() => onGroupingChange(mode)}
          className="inline-flex h-6 w-7 items-center justify-center rounded-md text-secondary hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-pressed:text-primary"
        >
          <Icon aria-hidden="true" className="h-4 w-4" />
        </button>
      ))}
    </div>
  );
}

const UngroupedDroppableZone: React.FC<UngroupedDroppableZoneProps> = ({
  unGroupedSessions,
  renderSession,
  historyGroups,
  pinnedGroup,
  grouping,
  onGroupingChange,
}) => {
  const { setNodeRef, isOver } = useDroppable({ id: 'ungrouped' });
  return (
    <div ref={setNodeRef} className="mt-1.5">
      {pinnedGroup && <SessionHistoryGroup group={pinnedGroup} renderSession={renderSession} />}
      <SessionHistoryHeader grouping={grouping} onGroupingChange={onGroupingChange} />
      <div className={isOver ? 'rounded-lg bg-blue-500/10 ring-1 ring-blue-400/30' : ''}>
        {grouping ? historyGroups.map(group => (
          <SessionHistoryGroup key={group.key} group={group} renderSession={renderSession} />
        )) : unGroupedSessions.map(renderSession)}
      </div>
    </div>
  );
};

interface UngroupedSessionListProps {
  sessions: CoworkSessionSummary[];
  externalOnly?: boolean;
  directory?: SessionDirectoryEntry[];
  workspaceDirectory?: SessionDirectoryEntry[];
  onVisibleSessionIdsChange?: (sessionIds: string[]) => void;
  isLoading?: boolean;
  loadFailed?: boolean;
  currentSessionId: string | null;
  isBatchMode: boolean;
  selectedIds: Set<string>;
  showBatchOption?: boolean;
  showCreateGroupButton?: boolean;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onExportSession: (sessionId: string) => void;
  onCopySession: (sessionId: string) => void;
  onToggleSelection: (sessionId: string) => void;
  onEnterBatchMode: (sessionId: string) => void;
  groupRecentSessionsByDate?: boolean;
}

const UngroupedSessionList: React.FC<UngroupedSessionListProps> = ({
  sessions: inputSessions,
  externalOnly = false,
  directory: inputDirectory = inputSessions,
  workspaceDirectory = inputDirectory,
  onVisibleSessionIdsChange,
  isLoading = false,
  loadFailed = false,
  currentSessionId,
  isBatchMode,
  selectedIds,
  showBatchOption = true,
  showCreateGroupButton = true,
  onSelectSession,
  onDeleteSession,
  onRenameSession,
  onExportSession,
  onCopySession,
  onToggleSelection,
  onEnterBatchMode,
  groupRecentSessionsByDate = false,
}) => {
  const dispatch = useDispatch();
  const sourcePanelId = useId();
  const pluginRevision = useSyncExternalStore(
    appBrowserRegistry.subscribe,
    appBrowserRegistry.getContextRevision,
  );

  const unreadSessionIds = useSelector(selectUnreadSessionIds);
  const sessionRuntimeActivity = useSelector(
    (state: RootState) => state.cowork.sessionRuntimeActivity,
  );
  const directory = useMemo<ListDirectoryEntry[]>(
    () =>
      inputDirectory.map(session => {
        const presentation = appBrowserRegistry.sessionPresentation(session.id);
        return {
          ...session,
          status: presentation.status ?? session.status,
          updatedAt: Math.max(session.updatedAt, presentation.updatedAt ?? 0),
        };
      }),
    // Registry projections live outside React; revision changes invalidate this metadata view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inputDirectory, pluginRevision],
  );
  const summaryById = useMemo(
    () => new Map(inputSessions.map(session => [session.id, session])),
    [inputSessions],
  );
  const unreadSessionIdSet = useMemo(() => new Set(unreadSessionIds), [unreadSessionIds]);
  const runtimeRunningSessionIds = useMemo(
    () =>
      new Set([
        ...Object.entries(sessionRuntimeActivity)
          .filter(([, running]) => running)
          .map(([sessionId]) => sessionId),
        ...directory
          .filter(session => !session.external?.readOnly && session.status === 'running')
          .map(session => session.id),
      ]),
    [sessionRuntimeActivity, directory],
  );
  const allGroups = useSelector(selectGroups);
  const groups = externalOnly ? EMPTY_SESSION_GROUPS : allGroups;
  const expandedGroupIds = useSelector(selectExpandedGroupIds);
  const {
    cli: cliSessions,
    appServer: appServerSessions,
    chromeExtension: chromeExtensionSessions,
    regular: regularSessions,
  } = useMemo(() => partitionSidebarSessions(directory), [directory]);
  const [sourceGroupExpansion, setSourceGroupExpansion] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const isSourceGroupExpanded = (id: string) => sourceGroupExpansion.get(id) ?? externalOnly;
  const sourceGroups = useMemo(() => [
    {
      id: 'chromeExtension',
      sessions: chromeExtensionSessions,
      label: 'chromeExtensionSessionGroup',
    },
    {
      id: 'cli',
      sessions: cliSessions,
      label: 'cliSessionGroup',
    },
    {
      id: 'appServer',
      sessions: appServerSessions,
      label: 'appServerSessionGroup',
    },
  ] as const, [chromeExtensionSessions, cliSessions, appServerSessions]);
  const currentSourceGroupId = sourceGroups.find(group =>
    group.sessions.some(session => session.id === currentSessionId),
  )?.id;

  useEffect(() => {
    if (currentSourceGroupId) {
      setSourceGroupExpansion(current => new Map(current).set(currentSourceGroupId, true));
    }
  }, [currentSessionId, currentSourceGroupId]);

  // DnD state
  const [activeSession, setActiveSession] = useState<CoworkSessionSummary | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    const activeId = event.active.id as string;
    // Only show drag overlay for sessions, not groups
    if (!activeId.startsWith('group-drag-')) {
      const session = summaryById.get(activeId);
      setActiveSession(session || null);
    } else {
      setActiveSession(null);
    }
  };

  const handleMoveToGroup = async (sessionId: string, groupId: string | null) => {
    if (!regularSessions.some(session => session.id === sessionId)) return;
    if (groupId !== null && !groups.some(group => group.id === groupId)) return;
    await coworkService.moveSessionToGroup(sessionId, groupId);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveSession(null);
    if (!over) return;

    const activeId = String(active.id);
    const targetId = String(over.id);

    // Group reordering
    if (activeId.startsWith('group-drag-')) {
      const draggedGroupId = activeId.replace('group-drag-', '');
      // Handle dropping onto another group header
      if (targetId.startsWith('group-') && !targetId.startsWith('group-drag-')) {
        const targetGroupId = targetId.replace('group-', '');
        if (draggedGroupId !== targetGroupId) {
          const fromIndex = groups.findIndex(g => g.id === draggedGroupId);
          const toIndex = groups.findIndex(g => g.id === targetGroupId);
          if (fromIndex < 0 || toIndex < 0) return;
          const newOrder = [...groups];
          const [moved] = newOrder.splice(fromIndex, 1);
          newOrder.splice(toIndex, 0, moved);
          const newSortOrders = newOrder.map((g, i) => ({ id: g.id, sortOrder: i }));
          for (const { id, sortOrder } of newSortOrders) {
            await coworkService.updateGroup(id, { sortOrder });
          }
          dispatch(reorderGroups(newOrder.map(g => g.id)));
        }
      }
      return;
    }

    // Session moving
    const sessionId = activeId;
    if (targetId.startsWith('group-') && !targetId.startsWith('group-drag-')) {
      const groupId = targetId.replace('group-', '');
      await handleMoveToGroup(sessionId, groupId);
    } else if (targetId === 'ungrouped') {
      await handleMoveToGroup(sessionId, null);
    }
  };

  // Group handlers
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);

  const handleToggleGroupExpand = (groupId: string) => {
    dispatch(toggleGroupExpanded(groupId));
  };

  const handleCreateGroup = async (input: CreateGroupInput) => {
    await coworkService.createGroup(input);
  };

  const handleUpdateGroup = async (id: string, input: UpdateGroupInput) => {
    await coworkService.updateGroup(id, input);
    dispatch(updateGroup({ id, updates: input }));
  };

  const handleDeleteGroup = async (groupId: string) => {
    await coworkService.deleteGroup(groupId);
    dispatch(deleteGroupAction(groupId));
  };

  const handleTogglePinned = async (sessionId: string, pinned: boolean) => {
    let succeeded = false;
    try {
      succeeded = await coworkService.setSessionPinned(sessionId, pinned);
    } catch {
      succeeded = false;
    }
    if (!succeeded) {
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: i18nService.t('updateConversationPinFailed'),
        }),
      );
    }
  };

  const handleMoveGroupUp = async (index: number) => {
    if (index <= 0) return;
    const newOrder = [...groups];
    [newOrder[index - 1], newOrder[index]] = [newOrder[index], newOrder[index - 1]];
    const groupIds = newOrder.map(g => g.id);
    await coworkService.reorderGroups(groupIds);
    dispatch(reorderGroups(groupIds));
  };

  const handleMoveGroupDown = async (index: number) => {
    if (index >= groups.length - 1) return;
    const newOrder = [...groups];
    [newOrder[index], newOrder[index + 1]] = [newOrder[index + 1], newOrder[index]];
    const groupIds = newOrder.map(g => g.id);
    await coworkService.reorderGroups(groupIds);
    dispatch(reorderGroups(groupIds));
  };

  // Separate ungrouped sessions
  const unGroupedSessions = useMemo(() => {
    const sortByRecentActivity = (a: ListDirectoryEntry, b: ListDirectoryEntry) => {
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
    };
    const pinned = regularSessions.filter(s => !s.groupId && s.pinned).sort(sortByRecentActivity);
    const unpinned = regularSessions
      .filter(s => !s.groupId && !s.pinned)
      .sort(sortByRecentActivity);
    return [...pinned, ...unpinned];
  }, [regularSessions]);

  // Grouped sessions by group ID
  const groupedSessionsByGroupId = useMemo(() => {
    const result = new Map<string, ListDirectoryEntry[]>(groups.map(group => [group.id, []]));
    for (const session of regularSessions) {
      if (session.groupId) result.get(session.groupId)?.push(session);
    }
    for (const sessions of result.values()) {
      sessions.sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          b.updatedAt - a.updatedAt ||
          b.createdAt - a.createdAt ||
          a.id.localeCompare(b.id),
      );
    }
    return result;
  }, [regularSessions, groups]);

  const [grouping, setGrouping] = useState<SessionHistoryGrouping>(() =>
    rendererPreferences.getItem(SESSION_HISTORY_GROUPING_PREFERENCE_KEY) ===
    SessionHistoryGrouping.Workspace
      ? SessionHistoryGrouping.Workspace
      : SessionHistoryGrouping.Time,
  );
  const groupSourceHistory = externalOnly && groupRecentSessionsByDate;
  const [sourceGroupings, setSourceGroupings] = useState<Partial<Record<SourceHistoryScope, SessionHistoryGrouping>>>({});
  const [historyExpansion, setHistoryExpansion] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const setHistoryGroupExpanded = (key: string, isExpanded: boolean) => {
    setHistoryExpansion(current => new Map(current).set(key, isExpanded));
  };
  const historyScopes = useMemo(() => groupSourceHistory
    ? sourceGroups.map(group => ({
      id: group.id,
      sessions: group.sessions,
      grouping: sourceGroupings[group.id] ?? SessionHistoryGrouping.Time,
    }))
    : [{ id: 'regular' as const, sessions: unGroupedSessions, grouping }],
  [groupSourceHistory, sourceGroups, sourceGroupings, unGroupedSessions, grouping]);
  const isHistoryScopeExpanded = (scope: SessionHistoryScope) =>
    scope === 'regular' || isSourceGroupExpanded(scope);
  const handleGroupingChange = (scopeId: SessionHistoryScope, next: SessionHistoryGrouping) => {
    const scope = historyScopes.find(scope => scope.id === scopeId);
    if (!scope || scope.grouping === next) return;
    const active = scope.sessions.find(entry => entry.id === currentSessionId && !entry.pinned);
    if (active) {
      const key = next === SessionHistoryGrouping.Workspace
        ? getSessionWorkspaceKey(active.cwd)
        : getSessionDateGroupKey(active);
      setHistoryGroupExpanded(historyGroupKey(scopeId, next, key), true);
    }
    if (scopeId === 'regular') {
      setGrouping(next);
      rendererPreferences.setItem(SESSION_HISTORY_GROUPING_PREFERENCE_KEY, next);
    } else {
      setSourceGroupings(current => ({ ...current, [scopeId]: next }));
    }
  };
  const visibleById = useMemo(() => new Map(directory.map(entry => [entry.id, entry])), [directory]);
  const workspaceGroups = useMemo(() => {
    if (!groupRecentSessionsByDate) return [];
    const workspaceScopes = historyScopes.filter(scope => scope.grouping === SessionHistoryGrouping.Workspace);
    if (workspaceScopes.length === 0) return [];
    const rawBuckets = partitionSidebarSessions(workspaceDirectory);
    return workspaceScopes.flatMap(({ id }) => {
      const candidates = rawBuckets[id]
        .filter(entry => !entry.pinned && (id !== 'regular' || !entry.groupId))
        .map(entry => visibleById.get(entry.id) ?? entry);
      const groups = groupSessionsByWorkspace(candidates, visibleById);
      const defaultGroup = groups.find(group => group.sessions.some(entry => entry.id === currentSessionId)) ?? groups[0];
      return groups.map(group => ({
        ...group,
        scope: id,
        key: historyGroupKey(id, SessionHistoryGrouping.Workspace, group.key),
        expandedByDefault: group === defaultGroup,
      }));
    });
  }, [groupRecentSessionsByDate, workspaceDirectory, historyScopes, visibleById, currentSessionId]);
  const workspaceExpansion = workspaceGroups.map(group => ({
    group,
    isExpanded: historyExpansion.get(group.key) ?? group.expandedByDefault,
  }));
  const expandedWorkspaceGroups = workspaceExpansion.flatMap(({ group, isExpanded }) =>
    isExpanded && isHistoryScopeExpanded(group.scope) ? [group] : [],
  );
  const workspacePageFor = useWorkspaceSessionPages(expandedWorkspaceGroups, visibleById, summaryById);
  const workspacePages = workspaceExpansion.map(({ group, isExpanded }) => ({
    group,
    isExpanded,
    ...workspacePageFor(group),
  }));
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(() => Date.now());
  const [pageLimits, setPageLimits] = useState<Record<string, number>>({});
  const [failedRequestKey, setFailedRequestKey] = useState<string | null>(null);
  const [retryRevision, setRetryRevision] = useState(0);
  useEffect(() => {
    if (!groupRecentSessionsByDate) return;
    let midnightTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextMidnight = () => {
      if (midnightTimer) clearTimeout(midnightTimer);
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
      midnightTimer = setTimeout(
        () => {
          setCalendarRefreshKey(Date.now());
          scheduleNextMidnight();
        },
        Math.max(1, nextMidnight - Date.now() + 100),
      );
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'visible') return;
      setCalendarRefreshKey(Date.now());
      scheduleNextMidnight();
    };
    scheduleNextMidnight();
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      if (midnightTimer) clearTimeout(midnightTimer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [groupRecentSessionsByDate]);

  const dateGroups = useMemo(() => {
    if (!groupRecentSessionsByDate) return [];
    return historyScopes.flatMap(({ id, sessions, grouping: mode }) => {
      const firstSession = sessions.find(entry => entry.id === currentSessionId) ?? sessions[0];
      const firstDateGroup = id !== 'regular' && firstSession &&
        getSessionDateGroupKey(firstSession, calendarRefreshKey);
      const groups = groupSessionsByDate(sessions, calendarRefreshKey);
      const shownGroups = mode === SessionHistoryGrouping.Workspace
        ? groups.filter(group => group.key === 'pinned')
        : groups;
      return shownGroups.map(group => {
        const normallyExpanded = !DEFAULT_COLLAPSED_SESSION_DATE_GROUP_KEYS.includes(group.key);
        return {
          scope: id,
          key: historyGroupKey(id, SessionHistoryGrouping.Time, group.key),
          date: group.key,
          sessions: group.sessions,
          expandedByDefault: normallyExpanded || group.key === firstDateGroup,
          loadAll: id === 'regular' && normallyExpanded,
        };
      });
    });
  }, [groupRecentSessionsByDate, historyScopes, calendarRefreshKey, currentSessionId]);
  const displayedDateGroups = dateGroups.map(group => ({
    ...group,
    isExpanded: historyExpansion.get(group.key) ?? group.expandedByDefault,
  }));
  const pageEntries = (key: string, entries: ListDirectoryEntry[], all = false) =>
    all ? entries : entries.slice(0, pageLimits[key] ?? SESSION_LIST_PAGE_SIZE);
  const visibleEntries = [
    ...(groupSourceHistory ? [] : sourceGroups).flatMap(group =>
      isSourceGroupExpanded(group.id) ? pageEntries(`source:${group.id}`, group.sessions) : [],
    ),
    ...groups.flatMap(group =>
      expandedGroupIds.includes(group.id)
        ? pageEntries(`group:${group.id}`, groupedSessionsByGroupId.get(group.id) ?? [])
        : [],
    ),
    ...displayedDateGroups.flatMap(group =>
      group.isExpanded && isHistoryScopeExpanded(group.scope)
        ? pageEntries(group.key, group.sessions, group.loadAll)
        : [],
    ),
    ...(groupRecentSessionsByDate ? [] : unGroupedSessions),
  ];
  const visibleWorkspaceEntries = workspacePages.flatMap(({ group, isExpanded, entries }) =>
    isExpanded && isHistoryScopeExpanded(group.scope)
      ? entries.filter(entry => visibleById.has(entry.id))
      : [],
  );
  const missingIds = visibleEntries
    .filter(entry => !summaryById.has(entry.id))
    .map(entry => entry.id);
  const requestKey = JSON.stringify(missingIds);
  useEffect(() => {
    if (requestKey === '[]') return;
    let cancelled = false;
    setFailedRequestKey(null);
    void coworkService.ensureSessionSummaries(JSON.parse(requestKey) as string[]).then(
      succeeded => {
        if (!cancelled && !succeeded) setFailedRequestKey(requestKey);
      },
      () => {
        if (!cancelled) setFailedRequestKey(requestKey);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [requestKey, retryRevision]);

  const visibleIdsKey = JSON.stringify(
    [...visibleEntries, ...visibleWorkspaceEntries]
      .filter(entry => summaryById.has(entry.id))
      .map(entry => entry.id),
  );
  useEffect(() => {
    onVisibleSessionIdsChange?.(JSON.parse(visibleIdsKey) as string[]);
  }, [visibleIdsKey, onVisibleSessionIdsChange]);

  const resolveSummaries = (entries: ListDirectoryEntry[]): CoworkSessionSummary[] =>
    entries.flatMap(entry => {
      const summary = summaryById.get(entry.id);
      return summary ? [{ ...summary, ...entry }] : [];
    });
  const pageProps = (key: string, entries: ListDirectoryEntry[], all = false) => {
    const page = pageEntries(key, entries, all);
    const missing = page.some(entry => !summaryById.has(entry.id));
    const failed = missing && failedRequestKey === requestKey;
    return {
      sessions: resolveSummaries(page),
      isLoading: missing && !failed,
      loadFailed: failed,
      hasMore: page.length < entries.length,
      onRetry: () => setRetryRevision(revision => revision + 1),
      onShowMore: () =>
        setPageLimits(current => ({
          ...current,
          [key]: (current[key] ?? SESSION_LIST_PAGE_SIZE) + SESSION_LIST_PAGE_SIZE,
        })),
    };
  };
  const datePages = displayedDateGroups.map(({ scope, key, date, sessions: entries, loadAll, isExpanded }) => {
    const { sessions, ...footer } = pageProps(key, entries, loadAll);
    return {
      scope,
      key,
      date,
      label: i18nService.t(dateGroupLabels[date]),
      count: entries.length,
      isCollapsed: !isExpanded,
      sessions,
      footer,
      onToggle: () => setHistoryGroupExpanded(key, !isExpanded),
    };
  });
  const workspaceLabelCounts = new Map<string, number>();
  for (const { group } of workspacePages) {
    const labelKey = `${group.scope}:${group.label}`;
    workspaceLabelCounts.set(labelKey, (workspaceLabelCounts.get(labelKey) ?? 0) + 1);
  }
  const historyGroups = [
    ...datePages,
    ...workspacePages.map(({ group, isExpanded, entries, footer }) => ({
      scope: group.scope,
      key: group.key,
      label: group.label || i18nService.t('sessionHistoryNoWorkspace'),
      path: group.path || undefined,
      showPath: (workspaceLabelCounts.get(`${group.scope}:${group.label}`) ?? 0) > 1,
      isWorkspace: true,
      count: group.visibleCount,
      isCollapsed: !isExpanded,
      sessions: resolveSummaries(entries.filter(entry => visibleById.has(entry.id))),
      footer,
      onToggle: () => setHistoryGroupExpanded(group.key, !isExpanded),
    })),
  ];
  const pinnedGroup = datePages.find(group => group.scope === 'regular' && group.date === 'pinned');

  const retryingSessionIds = useAutomaticErrorRetryIndicators();
  const renderHistorySession = (session: CoworkSessionSummary) => (
    <CoworkSessionItem
      key={session.id}
      session={session}
      hasUnread={unreadSessionIdSet.has(session.id)}
      isRuntimeRunning={runtimeRunningSessionIds.has(session.id)}
      isAutomaticRetryActive={retryingSessionIds.has(session.id)}
      isActive={session.id === currentSessionId}
      isBatchMode={isBatchMode}
      isSelected={selectedIds.has(session.id)}
      showBatchOption={showBatchOption}
      groups={groups}
      onSelect={() => onSelectSession(session.id)}
      onDelete={() => onDeleteSession(session.id)}
      onRename={title => onRenameSession(session.id, title)}
      onExport={() => onExportSession(session.id)}
      onCopy={() => onCopySession(session.id)}
      onTogglePinned={() => handleTogglePinned(session.id, !session.pinned)}
      onToggleSelection={() => onToggleSelection(session.id)}
      onEnterBatchMode={() => onEnterBatchMode(session.id)}
      onMoveToGroup={externalOnly ? undefined : groupId => handleMoveToGroup(session.id, groupId)}
    />
  );

  if (directory.length === 0 && isLoading) {
    return (
      <div
        role="status"
        aria-label={i18nService.t('startupSessionsLoading')}
        className="space-y-1 px-2.5 pt-4"
      >
        <div aria-hidden="true" className="mb-4 h-2 w-14 rounded-full bg-secondary opacity-15" />
        {['w-4/5', 'w-3/5', 'w-2/3'].map(width => (
          <div
            key={width}
            aria-hidden="true"
            className="rounded-xl px-1 py-3 motion-safe:animate-pulse"
          >
            <div className={`h-2 rounded-full bg-secondary opacity-20 ${width}`} />
            <div className="mt-2.5 h-1.5 w-1/3 rounded-full bg-secondary opacity-10" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className={groupSourceHistory ? 'space-y-1.5' : 'space-y-px'}>
        {/* 对话分组 section */}
        {!externalOnly && <div className="flex items-center justify-between px-2.5 py-1">
          <span className="text-xs font-medium text-secondary">
            {i18nService.t('groupedSessions')}
          </span>
          {showCreateGroupButton && (
            <button
              type="button"
              onClick={() => setIsCreateGroupOpen(true)}
              className="h-5 w-5 inline-flex items-center justify-center rounded text-secondary hover:text-foreground hover:bg-surface-raised transition-colors"
              aria-label="Create new group"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                className="h-3.5 w-3.5"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          )}
        </div>}
        {sourceGroups.map(sourceGroup => {
          if (sourceGroup.sessions.length === 0) return null;
          const { id } = sourceGroup;
          const label = i18nService.t(sourceGroup.label);
          const panelId = `${sourcePanelId}-${id}`;
          const isExpanded = isSourceGroupExpanded(id);
          return (
            <section key={id} aria-label={label}>
              <div className="flex items-center gap-0.5 px-2.5 py-1">
                <button
                  type="button"
                  className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-xs font-medium text-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  onClick={() =>
                    setSourceGroupExpansion(current =>
                      new Map(current).set(id, !(current.get(id) ?? externalOnly)),
                    )
                  }
                  aria-controls={panelId}
                  aria-expanded={isExpanded}
                >
                  <span className="truncate">{label}</span>
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={`h-3 w-3 shrink-0 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                  />
                </button>
                {groupSourceHistory && (
                  <SessionHistoryGroupingButtons
                    grouping={sourceGroupings[id] ?? SessionHistoryGrouping.Time}
                    onGroupingChange={next => handleGroupingChange(id, next)}
                    label={i18nService.t('sessionSourceGrouping').replace('{source}', label)}
                  />
                )}
              </div>
              <div id={panelId} hidden={!isExpanded}>
                {groupSourceHistory ? isExpanded && (
                  historyGroups.filter(group => group.scope === id).map(group => (
                    <SessionHistoryGroup key={group.key} group={group} renderSession={renderHistorySession} />
                  ))
                ) : (
                  <SessionGroupPanel
                    {...pageProps(`source:${id}`, sourceGroup.sessions)}
                    groups={[]}
                    isExpanded={isExpanded}
                    currentSessionId={currentSessionId}
                    unreadSessionIds={unreadSessionIds}
                    runtimeRunningSessionIds={runtimeRunningSessionIds}
                    retryingSessionIds={retryingSessionIds}
                    isBatchMode={isBatchMode}
                    selectedIds={selectedIds}
                    onSelectSession={onSelectSession}
                    onDeleteSession={onDeleteSession}
                    onRename={onRenameSession}
                    onExportSession={onExportSession}
                    onCopySession={onCopySession}
                    onTogglePinned={handleTogglePinned}
                    onToggleSelection={onToggleSelection}
                    onEnterBatchMode={onEnterBatchMode}
                  />
                )}
              </div>
            </section>
          );
        })}
        {groups.length > 0 && (
          <>
            {groups.map((group, index) => {
              const groupSessions = groupedSessionsByGroupId.get(group.id) ?? [];
              const isExpanded = expandedGroupIds.includes(group.id);
              return (
                <React.Fragment key={group.id}>
                  <SessionGroupHeader
                    group={group}
                    sessionCount={groupSessions.length}
                    isExpanded={isExpanded}
                    onToggleExpand={() => handleToggleGroupExpand(group.id)}
                    onRename={name => handleUpdateGroup(group.id, { name })}
                    onUpdateColor={color => handleUpdateGroup(group.id, { color })}
                    onDelete={() => handleDeleteGroup(group.id)}
                    onMoveUp={index > 0 ? () => handleMoveGroupUp(index) : undefined}
                    onMoveDown={
                      index < groups.length - 1 ? () => handleMoveGroupDown(index) : undefined
                    }
                  />
                  <SessionGroupPanel
                    {...pageProps(`group:${group.id}`, groupSessions)}
                    groups={groups}
                    isExpanded={isExpanded}
                    currentSessionId={currentSessionId}
                    unreadSessionIds={unreadSessionIds}
                    runtimeRunningSessionIds={runtimeRunningSessionIds}
                    retryingSessionIds={retryingSessionIds}
                    isBatchMode={isBatchMode}
                    selectedIds={selectedIds}
                    onSelectSession={onSelectSession}
                    onDeleteSession={onDeleteSession}
                    onRename={onRenameSession}
                    onExportSession={onExportSession}
                    onCopySession={onCopySession}
                    onTogglePinned={handleTogglePinned}
                    onToggleSelection={onToggleSelection}
                    onEnterBatchMode={onEnterBatchMode}
                    onMoveToGroup={handleMoveToGroup}
                  />
                </React.Fragment>
              );
            })}
          </>
        )}

        {directory.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 px-4">
            <ChatBubbleLeftRightIcon className="h-10 w-10 text-secondary/40 mb-3" />
            <p className="text-sm font-medium text-secondary mb-1">
              {i18nService.t(loadFailed ? 'startupSessionsError' : externalOnly ? 'noExternalSessions' : 'coworkNoSessions')}
            </p>
          </div>
        ) : !groupSourceHistory && regularSessions.length > 0 ? (
          <UngroupedDroppableZone
            unGroupedSessions={groupRecentSessionsByDate ? [] : resolveSummaries(unGroupedSessions)}
            renderSession={renderHistorySession}
            historyGroups={historyGroups.filter(group => group !== pinnedGroup)}
            pinnedGroup={pinnedGroup}
            grouping={groupRecentSessionsByDate ? grouping : undefined}
            onGroupingChange={next => handleGroupingChange('regular', next)}
          />
        ) : null}
      </div>

      {/* Drag overlay */}
      <DragOverlay>
        {activeSession && (
          <div className="px-3 py-2 rounded-lg bg-surface-raised shadow-lg border border-border opacity-90">
            <div className="text-xs font-medium text-foreground truncate">
              {activeSession.title}
            </div>
          </div>
        )}
      </DragOverlay>

      {!externalOnly && showCreateGroupButton && (
        <CreateGroupModal
          isOpen={isCreateGroupOpen}
          onClose={() => setIsCreateGroupOpen(false)}
          onCreate={handleCreateGroup}
          existingColors={groups.map(g => g.color)}
        />
      )}
    </DndContext>
  );
};

export default UngroupedSessionList;
